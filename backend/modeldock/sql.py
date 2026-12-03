"""Transactions and schema inspection used by the two SQL storage adapters."""

import sqlite3
from contextlib import contextmanager
from psycopg import connect
from psycopg.rows import dict_row


class Row(dict):
    def __getitem__(self, key):
        if isinstance(key, int):
            return tuple(self.values())[key]
        return super().__getitem__(key)


def indexed_dict_row(cursor):
    make = dict_row(cursor)
    return lambda values: Row(make(values))


class SQLiteSession:
    blob = "BLOB"
    sequence = "INTEGER PRIMARY KEY"

    def __init__(self, connection):
        self.raw = connection

    def execute(self, query, params=()):
        return self.raw.execute(query, params)

    def begin_write(self):
        self.execute("BEGIN IMMEDIATE")

    def has_column(self, table, column):
        return any(
            r["name"] == column for r in self.execute(f"PRAGMA table_info({table})")
        )

    def has_table(self, name):
        return (
            self.execute("SELECT 1 FROM sqlite_master WHERE name=?", (name,)).fetchone()
            is not None
        )


class PostgresSession:
    blob = "BYTEA"
    sequence = "BIGSERIAL PRIMARY KEY"

    def __init__(self, connection):
        self.raw = connection

    def execute(self, query, params=()):
        return self.raw.execute(query.replace("?", "%s"), params)

    def begin_write(self):
        self.execute("SELECT pg_advisory_xact_lock(1705692833)")

    def has_column(self, table, column):
        return (
            self.execute(
                "SELECT 1 FROM information_schema.columns WHERE table_schema='modeldock' AND table_name=? AND column_name=?",
                (table, column),
            ).fetchone()
            is not None
        )

    def has_table(self, name):
        return self.execute(
            "SELECT to_regclass(?) IS NOT NULL AS present", ("modeldock." + name,)
        ).fetchone()[0]


@contextmanager
def postgres_session(settings):
    with connect(
        host=settings["host"],
        port=settings["port"],
        dbname=settings["database"],
        user=settings["username"],
        password=settings["password"],
        sslmode=settings["sslmode"],
        connect_timeout=5,
        options="-c statement_timeout=20000 -c lock_timeout=5000",
        row_factory=indexed_dict_row,
    ) as conn:
        conn.execute("SET LOCAL search_path TO modeldock,pg_catalog")
        yield PostgresSession(conn)
