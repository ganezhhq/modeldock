"""Versioned local workflows using a constrained text pipeline."""

import json
import time
from typing import Literal
from uuid import uuid4

from fastapi import HTTPException
from pydantic import BaseModel, Field


from .retrieval import IndexSpec, Question

TEMPLATES = {
    "chat": ["input", "prompt", "model", "output"],
    "ingest": ["document", "embedding", "upsert", "output"],
    "rag": ["input", "retrieval", "model", "output"],
}


class Step(BaseModel):
    id: Literal[
        "input",
        "prompt",
        "model",
        "output",
        "document",
        "embedding",
        "upsert",
        "retrieval",
    ]
    x: float = Field(ge=-10000, le=10000)
    y: float = Field(ge=-10000, le=10000)


class Flow(BaseModel):
    template: Literal["chat", "ingest", "rag"] = "chat"
    asset: str = ""
    vector: str = ""
    index: str = ""
    name: str = Field(min_length=1, max_length=80)
    instruction: str = Field(default="", max_length=4000)
    connection: str
    model: str = Field(min_length=1, max_length=160)
    nodes: list[Step] = Field(min_length=4, max_length=4)
    edges: list[tuple[str, str]] = Field(min_length=3, max_length=3)
    workflow: str | None = None


class Invocation(BaseModel):
    confirm_write: bool = False
    text: str = Field(min_length=1, max_length=16000)


def register_flows(router, storage, find, client, index_document, answer_document):
    @router.get("/flows")
    def flows():
        with storage.connection() as db:
            return [
                dict(r)
                for r in db.execute(
                    "SELECT f.id,f.workflow,f.name,f.version FROM flows f WHERE version=(SELECT MAX(version) FROM flows WHERE workflow=f.workflow) ORDER BY f.name"
                )
            ]

    @router.get("/flows/{identifier}")
    def load(identifier: str):
        with storage.connection() as db:
            row = db.execute(
                "SELECT graph FROM flows WHERE id=?", (identifier,)
            ).fetchone()
            if not row:
                raise HTTPException(404, "Workflow version missing.")
            return json.loads(row[0])

    @router.post("/flows")
    def save(data: Flow):
        ordered = TEMPLATES[data.template]
        if {n.id for n in data.nodes} != set(ordered) or set(data.edges) != set(
            zip(ordered, ordered[1:])
        ):
            raise HTTPException(
                422, "Connect the template stages in their required order."
            )
        if data.template == "ingest":
            target = find(data.vector)
            if target["protocol"] != "qdrant" or not target["writable"]:
                raise HTTPException(422, "Select a writable Qdrant connection.")
            with storage.connection() as db:
                if not db.execute(
                    "SELECT 1 FROM assets WHERE area='knowledge' AND id=?",
                    (data.asset,),
                ).fetchone():
                    raise HTTPException(422, "Select an uploaded document.")
        elif data.template == "rag":
            with storage.connection() as db:
                if not db.execute(
                    "SELECT 1 FROM knowledge_indexes WHERE id=? AND state='ready'",
                    (data.index,),
                ).fetchone():
                    raise HTTPException(422, "Select a ready document index.")
        if find(data.connection)["protocol"] == "qdrant":
            raise HTTPException(422, "Select an inference connection.")
        identifier = str(uuid4())
        workflow = data.workflow or str(uuid4())
        data.workflow = workflow
        with storage.connection() as db:
            db.begin_write()
            version = db.execute(
                "SELECT COALESCE(MAX(version),0)+1 FROM flows WHERE workflow=?",
                (workflow,),
            ).fetchone()[0]
            db.execute(
                "INSERT INTO flows VALUES (?,?,?,?,?)",
                (identifier, workflow, version, data.name, data.model_dump_json()),
            )
        return {"id": identifier, "version": version, "workflow": workflow}

    @router.post("/flows/{identifier}/run")
    async def execute(identifier: str, data: Invocation):
        graph = load(identifier)
        row = find(graph["connection"])
        history = [
            {"role": "system", "content": graph["instruction"]},
            {"role": "user", "content": data.text},
        ]
        ollama = row["protocol"] == "ollama"
        started = time.monotonic()
        template = graph.get("template", "chat")
        sources = []
        if template == "ingest":
            if not data.confirm_write:
                raise HTTPException(
                    409, "Confirm writing chunks to the saved Qdrant target."
                )
            index = await index_document(
                graph["asset"],
                IndexSpec(
                    vector=graph["vector"],
                    embedding=graph["connection"],
                    model=graph["model"],
                ),
            )
            output = "Document index ready: " + index["id"]
        elif template == "rag":
            result = await answer_document(
                graph["index"],
                Question(
                    text=data.text, connection=graph["connection"], model=graph["model"]
                ),
            )
            output = result["answer"]
            sources = result["sources"]
        else:
            async with client(row) as session:
                response = await session.post(
                    "api/chat" if ollama else "chat/completions",
                    json={
                        "model": graph["model"],
                        "messages": history,
                        "stream": False,
                    },
                )
                response.raise_for_status()
                result = response.json()
                output = (
                    result["message"] if ollama else result["choices"][0]["message"]
                )["content"]
        elapsed = round(time.monotonic() - started, 3)
        with storage.connection() as db:
            db.execute(
                "INSERT INTO flow_runs VALUES (?,?,?,?)",
                (str(uuid4()), identifier, elapsed, output[:200000]),
            )
        return {
            "output": output[:200000],
            "version": identifier,
            "seconds": elapsed,
            "sources": sources,
        }
