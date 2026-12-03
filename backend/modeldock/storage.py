"""SQLite installation and schema version 1, scoped to the operator's data directory."""

import json
import os
import sqlite3
import tempfile
from contextlib import closing, contextmanager
from pathlib import Path
from uuid import uuid4

from filelock import FileLock
from cryptography.fernet import Fernet, InvalidToken
import psycopg
from .sql import postgres_session, SQLiteSession


class StorageUnavailable(Exception):
    pass


class Storage:
    def __init__(self, root: Path):
        self.root = root.resolve()
        self.config = self.root / "installation.json"
        self.database = self.root / "modeldock.sqlite3"

    @contextmanager
    def connection(self):
        installation = json.loads(self.config.read_text(encoding="utf8"))
        if installation["provider"] == "postgres":
            options = self.pg_settings(installation)
            with postgres_session(options) as db:
                row = db.execute(
                    "SELECT version, identity FROM installation"
                ).fetchone()
                if (
                    not row
                    or row["identity"] != installation["id"]
                    or row["version"] != 1
                ):
                    raise StorageUnavailable()
                yield db
            return
        if installation["provider"] != "sqlite":
            raise StorageUnavailable()
        with closing(
            sqlite3.connect(self.database.as_uri() + "?mode=rw", uri=True)
        ) as db:
            db.row_factory = sqlite3.Row
            row = db.execute("SELECT version, identity FROM installation").fetchone()
            if row is None:
                raise StorageUnavailable()
            version, identity = row
            if version != 1 or identity != installation["id"]:
                raise StorageUnavailable()
            with db:
                yield SQLiteSession(db)

    def state(self):
        if not self.config.exists():
            return "recovery" if self.database.exists() else "storage"
        try:
            settings = json.loads(self.config.read_text(encoding="utf8"))
            if (
                settings["provider"] in {"sqlite", "postgres"}
                and settings["phase"] == "initializing"
            ):
                return "initializing"
            if settings["phase"] != "ready":
                return "recovery"
            with self.connection() as db:
                owner = db.execute("SELECT id FROM users WHERE id=1").fetchone()
                return "login" if owner else "owner"
        except (
            OSError,
            sqlite3.Error,
            psycopg.Error,
            InvalidToken,
            ValueError,
            TypeError,
            KeyError,
            StorageUnavailable,
        ):
            return "recovery"

    def test(self):
        self.root.mkdir(mode=0o700, parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=self.root) as probe:
            with closing(sqlite3.connect(Path(probe) / "probe.db")) as db, db:
                db.execute("CREATE TABLE probe (id INTEGER)")
                db.execute("INSERT INTO probe VALUES (1)")

    def initialize(self, options=None):
        self.root.mkdir(mode=0o700, parents=True, exist_ok=True)
        with FileLock(self.root / "setup.lock", timeout=5):
            state = self.state()
            if state not in {"storage", "initializing"}:
                return state
            previous = (
                json.loads(self.config.read_text()) if state == "initializing" else {}
            )
            if previous.get("provider") == "postgres" or (
                state == "storage" and options and options["provider"] == "postgres"
            ):
                if not previous:
                    self.test_postgres(options)
                    previous = {
                        "provider": "postgres",
                        "id": str(uuid4()),
                        "phase": "initializing",
                        "settings": self.encrypt_options(options),
                    }
                    self.write_config(previous)
                options = self.pg_settings(previous)
                with postgres_session(options) as db:
                    db.begin_write()
                    if db.has_table("installation"):
                        row = db.execute(
                            "SELECT identity,version FROM installation"
                        ).fetchone()
                        if (
                            not row
                            or row["identity"] != previous["id"]
                            or row["version"] != 1
                        ):
                            raise StorageUnavailable()
                    else:
                        db.execute("CREATE SCHEMA modeldock")
                        self.create_tables(db, previous["id"])
                previous["phase"] = "ready"
                self.write_config(previous)
                return self.state()
            if state == "storage":
                identity = str(uuid4())
                self.save_config(identity, "initializing")
            else:
                identity = json.loads(self.config.read_text(encoding="utf8"))["id"]
            if self.database.exists():
                # A crash can occur between publishing the schema and marking it ready.
                with self.connection() as db:
                    db.execute("SELECT id FROM users LIMIT 1")
            else:
                with tempfile.TemporaryDirectory(dir=self.root) as staging:
                    candidate = Path(staging) / "schema.db"
                    self.create_schema(candidate, identity)
                    os.replace(candidate, self.database)
            self.save_config(identity, "ready")
            return self.state()

    def test_postgres(self, options):
        self.test()
        with postgres_session(options) as db:
            if db.execute(
                "SELECT to_regnamespace('modeldock') IS NOT NULL AS used"
            ).fetchone()[0]:
                raise StorageUnavailable(
                    "This database already has a ModelDock schema. Restore its matching installation configuration."
                )
            if not db.execute(
                "SELECT has_database_privilege(current_user,current_database(),'CREATE') AS allowed"
            ).fetchone()[0]:
                raise StorageUnavailable(
                    "The database account needs CREATE privilege for the ModelDock schema."
                )

    def encrypt_options(self, options):
        key = self.root / "database.key"
        if not key.exists():
            with os.fdopen(
                os.open(key, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), "wb"
            ) as f:
                f.write(Fernet.generate_key())
        return Fernet(key.read_bytes()).encrypt(json.dumps(options).encode()).decode()

    def pg_settings(self, config):
        return json.loads(
            Fernet((self.root / "database.key").read_bytes()).decrypt(
                config["settings"].encode()
            )
        )

    def save_config(self, identity, phase):
        self.write_config({"provider": "sqlite", "id": identity, "phase": phase})

    def write_config(self, settings):
        with tempfile.NamedTemporaryFile(
            dir=self.root, delete=False, mode="w"
        ) as config:
            json.dump(settings, config)
            config.flush()
            os.fsync(config.fileno())
        os.replace(config.name, self.config)

    @staticmethod
    def create_schema(candidate, identity):
        with closing(sqlite3.connect(candidate)) as db, db:
            db.execute("BEGIN IMMEDIATE")
            Storage.create_tables(db, identity)

    @staticmethod
    def create_tables(db, identity):
        db.execute(
            "CREATE TABLE installation (identity TEXT PRIMARY KEY, version INTEGER NOT NULL)"
        )
        db.execute("INSERT INTO installation VALUES (?, 1)", (identity,))
        db.execute(
            "CREATE TABLE users (id INTEGER PRIMARY KEY CHECK(id=1), username TEXT UNIQUE NOT NULL, display_name TEXT NOT NULL, password_hash TEXT NOT NULL)"
        )
        db.execute(
            "CREATE TABLE sessions (digest TEXT PRIMARY KEY, expires INTEGER NOT NULL)"
        )
        db.execute("CREATE INDEX sessions_expiry ON sessions(expires)")
