import hashlib
import os
import secrets
import sqlite3
import psycopg
from typing import Literal
import time
from collections import deque
from pathlib import Path
from threading import Lock

from argon2 import PasswordHasher
from argon2.exceptions import VerifyMismatchError
from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from filelock import Timeout
from pydantic import BaseModel, Field

from .storage import Storage, StorageUnavailable

PREFIX = "/api/v1"
ORIGINS = {
    "http://localhost:8080",
    "http://127.0.0.1:8080",
    "http://localhost:3000",
    "http://127.0.0.1:3000",
}
local_web_port = os.getenv("PORT", "")
if (
    local_web_port.isascii()
    and local_web_port.isdecimal()
    and 1 <= int(local_web_port) <= 65535
):
    ORIGINS.update(
        {f"http://localhost:{local_web_port}", f"http://127.0.0.1:{local_web_port}"}
    )

COOKIE = "modeldock_session"
SESSION_SECONDS = 12 * 3600
hasher = PasswordHasher()


class StoreOptions(BaseModel):
    provider: Literal["sqlite", "postgres"] = "sqlite"
    host: str = Field(default="127.0.0.1", max_length=253)
    port: int = Field(default=5432, ge=1, le=65535)
    database: str = Field(default="modeldock", min_length=1, max_length=80)
    username: str = Field(default="modeldock", min_length=1, max_length=80)
    password: str = Field(default="", max_length=512)
    sslmode: Literal["require", "verify-full", "disable"] = "require"

    def approved(self):
        if self.provider == "postgres":
            allowed = os.getenv("MODELDOCK_POSTGRES_HOST", "127.0.0.1")
            if self.host != allowed or (
                self.sslmode == "disable"
                and self.host not in {"127.0.0.1", "localhost", "postgres"}
            ):
                raise HTTPException(
                    422,
                    "Use the operator-approved PostgreSQL host and TLS for remote access.",
                )
        return self.model_dump()


class Credentials(BaseModel):
    username: str = Field(min_length=1, max_length=80)
    password: str = Field(min_length=1, max_length=256)


class Owner(Credentials):
    display_name: str = Field(min_length=1, max_length=100)
    password: str = Field(min_length=12, max_length=256)
    confirmation: str = Field(max_length=256)


def digest(token):
    return hashlib.sha256(token.encode()).hexdigest()


def create_app(root):
    api = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
    storage = Storage(Path(root))
    attempts = deque()
    throttle = Lock()

    @api.middleware("http")
    async def local_access(request, call_next):
        if (
            not request.client
            or request.client.host not in {"127.0.0.1", "::1"}
            or request.url.hostname not in {"localhost", "127.0.0.1"}
        ):
            return JSONResponse({"detail": "Local access required."}, status_code=403)
        if request.method != "GET" and (
            request.headers.get("origin") not in ORIGINS
            or request.headers.get("x-modeldock-request") != "1"
        ):
            return JSONResponse(
                {"detail": "Open ModelDock on its local address."}, status_code=403
            )
        response = await call_next(request)
        response.headers["Cache-Control"] = "no-store"
        return response

    @api.exception_handler(RequestValidationError)
    async def invalid(request, exc):
        return JSONResponse(
            {"detail": "Review the required fields and their lengths."}, status_code=422
        )

    async def unavailable(request, exc):
        return JSONResponse(
            {
                "detail": "Check the installation files and data folder permissions, then retry."
            },
            status_code=503,
        )

    for error in (
        sqlite3.Error,
        psycopg.Error,
        OSError,
        StorageUnavailable,
        Timeout,
        ValueError,
        KeyError,
        TypeError,
    ):
        api.add_exception_handler(error, unavailable)

    @api.get(PREFIX + "/health")
    def health():
        return {"status": "ok"}

    @api.get(PREFIX + "/setup/status")
    def status():
        return {"state": storage.state()}

    @api.post(PREFIX + "/setup/test")
    def test_storage(options: StoreOptions = StoreOptions()):
        if storage.state() != "storage":
            raise HTTPException(409, "Storage has already been configured.")
        if options.provider == "postgres":
            storage.test_postgres(options.approved())
        else:
            storage.test()
        return {"state": "tested"}

    @api.post(PREFIX + "/setup/initialize")
    def initialize(options: StoreOptions = StoreOptions()):
        if storage.initialize(options.approved()) != "owner":
            raise HTTPException(409, "Check the current installation status.")
        return {"state": "owner"}

    @api.post(PREFIX + "/setup/owner")
    def owner(data: Owner):
        if (
            data.password != data.confirmation
            or not data.username.strip()
            or not data.display_name.strip()
        ):
            raise HTTPException(
                422, "Enter an account name, display name and matching passwords."
            )
        if storage.state() != "owner":
            raise HTTPException(409, "Owner setup is closed.")
        password_hash = hasher.hash(data.password)
        with storage.connection() as db:
            try:
                db.execute(
                    "INSERT INTO users VALUES (1, ?, ?, ?)",
                    (data.username.strip(), data.display_name.strip(), password_hash),
                )
            except (sqlite3.IntegrityError, psycopg.IntegrityError):
                raise HTTPException(409, "An owner already exists.")
        return {"state": "login"}

    @api.post(PREFIX + "/auth/login")
    def login(data: Credentials, request: Request, response: Response):
        with throttle:
            now = time.monotonic()
            while attempts and attempts[0] <= now - 60:
                attempts.popleft()
            if len(attempts) >= 8:
                raise HTTPException(429, "Try signing in again in a minute.")
            attempts.append(now)
        with storage.connection() as db:
            user = db.execute("SELECT * FROM users WHERE id=1").fetchone()
            try:
                valid = user and hasher.verify(user["password_hash"], data.password)
            except VerifyMismatchError:
                valid = False
            if not valid or user["username"] != data.username.strip():
                raise HTTPException(401, "Username or password is incorrect.")
            token = secrets.token_urlsafe(32)
            db.execute(
                "DELETE FROM sessions WHERE expires<=? OR digest=?",
                (time.time(), digest(request.cookies.get(COOKIE, ""))),
            )
            db.execute(
                "INSERT INTO sessions VALUES (?, ?)",
                (digest(token), int(time.time()) + SESSION_SECONDS),
            )
            response.set_cookie(
                COOKIE,
                token,
                httponly=True,
                samesite="strict",
                max_age=SESSION_SECONDS,
                path="/api/v1",
            )
            return {"display_name": user["display_name"]}

    @api.get(PREFIX + "/auth/me")
    def me(request: Request):
        with storage.connection() as db:
            user = db.execute(
                "SELECT display_name FROM users WHERE id=1 AND EXISTS (SELECT 1 FROM sessions WHERE digest=? AND expires>?)",
                (digest(request.cookies.get(COOKIE, "")), time.time()),
            ).fetchone()
            if user is None:
                raise HTTPException(401, "Sign in to continue.")
            return dict(user)

    @api.post(PREFIX + "/auth/logout")
    def logout(request: Request, response: Response):
        with storage.connection() as db:
            db.execute(
                "DELETE FROM sessions WHERE digest=?",
                (digest(request.cookies.get(COOKIE, "")),),
            )
        response.delete_cookie(COOKIE, path="/api/v1")
        return {"state": "login"}

    from .workspace import register

    register(api, storage, me)
    return api


app = create_app(os.getenv("MODELDOCK_DATA_DIR", ".modeldock"))
