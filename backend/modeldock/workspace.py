"""Authenticated local model connections, saved conversations, and Qdrant browsing."""

import asyncio
import json
import os
import time
from contextlib import asynccontextmanager
from typing import Literal
from uuid import uuid4

import httpx
from cryptography.fernet import Fernet
from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import StreamingResponse
from filelock import FileLock
from pydantic import BaseModel, Field

# Each choice names an exact service and protocol. Prevent arbitrary proxy requests.
TARGETS = {
    "ollama": "http://127.0.0.1:11434",
    "compatible": "http://127.0.0.1:1234/v1",
    "qdrant": "http://127.0.0.1:6333",
}


class Connection(BaseModel):
    name: str = Field(min_length=1, max_length=80, pattern=r"\S")
    protocol: Literal["ollama", "compatible", "qdrant"]
    url: str = Field(max_length=500)
    writable: bool = False
    manage_vectors: bool = False
    key: str = Field(default="", max_length=4096)


class Turn(BaseModel):
    connection: str
    model: str = Field(min_length=1, max_length=200)
    prompt: str = Field(min_length=1, max_length=16000, pattern=r"\S")
    conversation: str | None = None
    regenerate: bool = False
    system: str = Field(default="", max_length=4000)
    limit: int = Field(default=512, ge=1, le=4096)
    temperature: float = Field(default=0.7, ge=0, le=2)


class Title(BaseModel):
    title: str = Field(min_length=1, max_length=100, pattern=r"\S")


def register(api, storage, owner):
    router = APIRouter(prefix="/api/v1", dependencies=[Depends(owner)])

    def migrate():
        with storage.connection() as db:
            db.begin_write()
            db.execute(
                f"CREATE TABLE IF NOT EXISTS connections (id TEXT PRIMARY KEY, name TEXT NOT NULL, protocol TEXT NOT NULL, url TEXT NOT NULL, secret {db.blob}, status TEXT NOT NULL)"
            )
            if not db.has_column("connections", "writable"):
                db.execute(
                    "ALTER TABLE connections ADD COLUMN writable INTEGER NOT NULL DEFAULT 0"
                )
            if not db.has_column("connections", "manage_vectors"):
                db.execute(
                    "ALTER TABLE connections ADD COLUMN manage_vectors INTEGER NOT NULL DEFAULT 0"
                )
            db.execute(
                f"CREATE TABLE IF NOT EXISTS assets (area TEXT,id TEXT,name TEXT,count INTEGER,content TEXT,original {db.blob},PRIMARY KEY(area,id))"
            )
            db.execute(
                "CREATE TABLE IF NOT EXISTS knowledge_indexes (id TEXT PRIMARY KEY,asset TEXT,vector TEXT,embedding TEXT,model TEXT,state TEXT,UNIQUE(asset,vector,embedding,model))"
            )
            db.execute(
                "CREATE TABLE IF NOT EXISTS flows (id TEXT PRIMARY KEY,workflow TEXT,version INTEGER,name TEXT,graph TEXT,UNIQUE(workflow,version))"
            )
            db.execute(
                "CREATE TABLE IF NOT EXISTS background_jobs (id TEXT PRIMARY KEY,asset TEXT,spec TEXT,state TEXT,index_id TEXT,error TEXT,created DOUBLE PRECISION)"
            )
            db.execute(
                "CREATE TABLE IF NOT EXISTS flow_runs (id TEXT PRIMARY KEY, version TEXT, seconds DOUBLE PRECISION, output TEXT)"
            )
            db.execute(
                "CREATE TABLE IF NOT EXISTS training_jobs (id TEXT PRIMARY KEY,dataset TEXT,state TEXT,created DOUBLE PRECISION)"
            )
            db.execute(
                "CREATE TABLE IF NOT EXISTS training_runner (id INTEGER PRIMARY KEY,model TEXT,seen DOUBLE PRECISION)"
            )
            db.execute(
                "CREATE TABLE IF NOT EXISTS conversations (id TEXT PRIMARY KEY, title TEXT NOT NULL, updated DOUBLE PRECISION NOT NULL)"
            )
            db.execute(
                f"CREATE TABLE IF NOT EXISTS messages (id {db.sequence}, conversation TEXT NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL, state TEXT NOT NULL, model TEXT NOT NULL)"
            )
            db.execute(
                "CREATE INDEX IF NOT EXISTS message_history ON messages(conversation,id)"
            )

    router.dependencies.append(Depends(migrate))

    def cipher():
        path = storage.root / "credentials.key"
        with FileLock(storage.root / "credentials.lock", timeout=5):
            if not path.exists():
                with os.fdopen(
                    os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "wb"
                ) as f:
                    f.write(Fernet.generate_key())
            return Fernet(path.read_bytes())

    def endpoint(protocol):
        return os.getenv(
            "MODELDOCK_" + protocol.upper() + "_URL", TARGETS[protocol]
        ).rstrip("/")

    def find(identifier):
        with storage.connection() as db:
            row = db.execute(
                "SELECT * FROM connections WHERE id=?", (identifier,)
            ).fetchone()
            if not row:
                raise HTTPException(404, "Connection no longer exists.")
            if row["url"] != endpoint(row["protocol"]):
                raise HTTPException(
                    409, "Endpoint permission changed. Add the connection again."
                )
            return dict(row)

    @asynccontextmanager
    async def client(row):
        headers = {}
        if row["secret"]:
            key = cipher().decrypt(row["secret"]).decode()
            headers = (
                {"api-key": key}
                if row["protocol"] == "qdrant"
                else {"Authorization": "Bearer " + key}
            )
        async with httpx.AsyncClient(
            base_url=row["url"] + "/",
            headers=headers,
            timeout=30,
            trust_env=False,
            follow_redirects=False,
        ) as session:
            try:
                yield session
            except httpx.HTTPStatusError as error:
                denied = error.response.status_code in (401, 403)
                raise HTTPException(
                    502,
                    "Authentication failed."
                    if denied
                    else "The service rejected this request.",
                ) from None
            except (httpx.HTTPError, ValueError, KeyError, TypeError):
                raise HTTPException(
                    502, "Service unreachable or response unreadable."
                ) from None

    @router.get("/connections")
    def connections():
        with storage.connection() as db:
            rows = db.execute(
                "SELECT id,name,protocol,url,status,manage_vectors FROM connections ORDER BY name"
            ).fetchall()
        return {
            "items": [dict(r) for r in rows],
            "endpoints": {p: endpoint(p) for p in TARGETS},
        }

    @router.post("/connections")
    def add(data: Connection):
        if data.url.rstrip("/") != endpoint(data.protocol):
            raise HTTPException(
                422, "Use the approved endpoint shown for this service."
            )
        identifier = str(uuid4())
        secret = cipher().encrypt(data.key.encode()) if data.key else None
        with storage.connection() as db:
            db.execute(
                "INSERT INTO connections VALUES (?,?,?,?,?,?,?,?)",
                (
                    identifier,
                    data.name.strip(),
                    data.protocol,
                    endpoint(data.protocol),
                    secret,
                    "Untested",
                    int(data.protocol == "qdrant" and data.writable),
                    int(data.protocol == "qdrant" and data.manage_vectors),
                ),
            )
        return {"id": identifier}

    @router.post("/connections/{identifier}/test")
    async def inspect(identifier: str):
        row = find(identifier)
        protocol = row["protocol"]
        try:
            async with client(row) as session:
                response = await session.get(
                    {
                        "ollama": "api/tags",
                        "compatible": "models",
                        "qdrant": "collections",
                    }[protocol]
                )
                response.raise_for_status()
                payload = response.json()
                if protocol == "qdrant":
                    items = [item["name"] for item in payload["result"]["collections"]]
                elif protocol == "ollama":
                    items = [item["name"] for item in payload["models"]]
                else:
                    items = [item["id"] for item in payload["data"]]
        except HTTPException as error:
            with storage.connection() as db:
                db.execute(
                    "UPDATE connections SET status=? WHERE id=?",
                    (
                        "Authentication failed"
                        if error.detail == "Authentication failed."
                        else "Unreachable",
                        identifier,
                    ),
                )
            raise
        with storage.connection() as db:
            db.execute(
                "UPDATE connections SET status='Connected' WHERE id=?", (identifier,)
            )
        return {"items": items}

    @router.get("/conversations")
    def history():
        with storage.connection() as db:
            return [
                dict(r)
                for r in db.execute(
                    "SELECT * FROM conversations ORDER BY updated DESC LIMIT 100"
                )
            ]

    @router.get("/conversations/{identifier}")
    def messages(identifier: str):
        with storage.connection() as db:
            return [
                dict(r)
                for r in db.execute(
                    "SELECT role,content,state,model FROM messages WHERE conversation=? ORDER BY id",
                    (identifier,),
                )
            ]

    @router.patch("/conversations/{identifier}")
    def rename(identifier: str, data: Title):
        with storage.connection() as db:
            if not db.execute(
                "UPDATE conversations SET title=? WHERE id=?",
                (data.title.strip(), identifier),
            ).rowcount:
                raise HTTPException(404, "Conversation missing.")
        return {"id": identifier}

    @router.delete("/conversations/{identifier}")
    def remove(identifier: str):
        with storage.connection() as db:
            db.execute("DELETE FROM messages WHERE conversation=?", (identifier,))
            db.execute("DELETE FROM conversations WHERE id=?", (identifier,))
        return {"id": identifier}

    @router.post("/chat")
    async def chat(data: Turn):
        row = find(data.connection)
        if row["protocol"] == "qdrant":
            raise HTTPException(422, "Select a model connection.")
        identifier = data.conversation or str(uuid4())
        with storage.connection() as db:
            db.begin_write()
            if data.conversation:
                if not db.execute(
                    "SELECT id FROM conversations WHERE id=?", (identifier,)
                ).fetchone():
                    raise HTTPException(404, "Conversation no longer exists.")
                db.execute(
                    "UPDATE conversations SET updated=? WHERE id=?",
                    (time.time(), identifier),
                )
            else:
                db.execute(
                    "INSERT INTO conversations VALUES (?,?,?)",
                    (identifier, data.prompt.strip()[:70], time.time()),
                )
            if data.regenerate:
                last = db.execute(
                    "SELECT id,role FROM messages WHERE conversation=? ORDER BY id DESC LIMIT 1",
                    (identifier,),
                ).fetchone()
                if not last or last["role"] != "assistant":
                    raise HTTPException(409, "No reply available to regenerate.")
                db.execute("DELETE FROM messages WHERE id=?", (last["id"],))
            else:
                db.execute(
                    "INSERT INTO messages(conversation,role,content,state,model) VALUES (?,'user',?,'complete',?)",
                    (identifier, data.prompt, data.model),
                )
            history = [
                dict(r)
                for r in db.execute(
                    "SELECT role,content FROM messages WHERE conversation=? AND state='complete' ORDER BY id DESC LIMIT 24",
                    (identifier,),
                )
            ][::-1]
            if data.system:
                history.insert(0, {"role": "system", "content": data.system})
            message = db.execute(
                "INSERT INTO messages(conversation,role,content,state,model) VALUES (?,'assistant','','interrupted',?) RETURNING id",
                (identifier, data.model),
            ).fetchone()[0]

        def event(**values):
            return "data: " + json.dumps(values) + "\n\n"

        async def stream():
            chunks = []
            length = 0
            state = "interrupted"
            problem = "The model stream ended early."
            ollama = row["protocol"] == "ollama"
            body = {"model": data.model, "messages": history, "stream": True}
            if ollama:
                body["options"] = {
                    "temperature": data.temperature,
                    "num_predict": data.limit,
                }
            else:
                body["temperature"] = data.temperature
                body["max_tokens"] = data.limit
            try:
                yield event(conversation=identifier)
                async with asyncio.timeout(300), client(row) as session:
                    async with session.stream(
                        "POST", "api/chat" if ollama else "chat/completions", json=body
                    ) as response:
                        response.raise_for_status()
                        async for line in response.aiter_lines():
                            if not line or (
                                not ollama and not line.startswith("data:")
                            ):
                                continue
                            raw = line if ollama else line[5:].strip()
                            if raw == "[DONE]":
                                state = "complete"
                                break
                            item = json.loads(raw)
                            if "error" in item:
                                break
                            if ollama:
                                delta = item.get("message", {}).get("content", "")
                            else:
                                choices = item.get("choices") or []
                                delta = (
                                    choices[0]["delta"].get("content")
                                    if choices
                                    else ""
                                )
                            if delta:
                                length += len(delta)
                                if length > 200000:
                                    problem = "Response size limit reached."
                                    break
                                chunks.append(delta)
                                yield event(delta=delta)
                            if ollama and item.get("done"):
                                state = "complete"
                                break
            except (TimeoutError, HTTPException) as error:
                problem = (
                    error.detail
                    if isinstance(error, HTTPException)
                    else "The generation timed out."
                )
            finally:
                with storage.connection() as db:
                    db.execute(
                        "UPDATE messages SET content=?,state=? WHERE id=?",
                        ("".join(chunks), state, message),
                    )
            yield event(state=state, error=None if state == "complete" else problem)

        return StreamingResponse(stream(), media_type="text/event-stream")

    from .flows import register_flows
    from .library import register_library
    from .retrieval import register_retrieval
    from .training import register_training
    from .vectors import register_vectors

    register_library(router, storage)
    api.state.index_document, answer_document = register_retrieval(
        router, storage, find, client
    )
    register_flows(
        router, storage, find, client, api.state.index_document, answer_document
    )
    register_training(router, storage)
    register_vectors(router, find, client)
    api.include_router(router)
