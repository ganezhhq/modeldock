"""Durable indexing jobs. The broker carries only an application job ID."""

import asyncio
import json
import os
import time
from pathlib import Path
from uuid import uuid4

from celery import Celery
from celery.signals import worker_ready
from fastapi import HTTPException
from filelock import FileLock, Timeout

from .storage import Storage

queue = Celery(
    "modeldock",
    broker=os.getenv("MODELDOCK_BROKER_URL", "amqp://guest:guest@127.0.0.1//"),
)
queue.conf.update(
    task_serializer="json",
    accept_content=["json"],
    task_acks_late=True,
    task_reject_on_worker_lost=True,
    worker_prefetch_multiplier=1,
    broker_connection_retry_on_startup=True,
    task_default_queue="modeldock.indexing",
    task_ignore_result=True,
)


def submit(storage, asset, spec):
    identifier = str(uuid4())
    with storage.connection() as db:
        db.execute(
            "INSERT INTO background_jobs VALUES (?,?,?,?,?,?,?)",
            (
                identifier,
                asset,
                spec.model_dump_json(),
                "queued",
                None,
                None,
                time.time(),
            ),
        )
    try:
        process.apply_async(args=[identifier], retry=False)
    except Exception:
        raise HTTPException(
            503,
            "The index job was saved. Restore the queue connection and restart the worker to resume it.",
        ) from None
    return {"job": identifier}


@queue.task(name="modeldock.index", acks_late=True)
def process(identifier):
    from .api import app
    from .retrieval import IndexSpec

    storage = Storage(Path(os.getenv("MODELDOCK_DATA_DIR", ".modeldock")))
    try:
        with FileLock(storage.root / (str(identifier) + ".job.lock"), timeout=0):
            with storage.connection() as db:
                job = db.execute(
                    "SELECT * FROM background_jobs WHERE id=?", (identifier,)
                ).fetchone()
                if not job or job["state"] in {"succeeded", "failed"}:
                    return
                db.execute(
                    "UPDATE background_jobs SET state='running' WHERE id=?",
                    (identifier,),
                )
            try:
                result = asyncio.run(
                    app.state.index_document(
                        job["asset"], IndexSpec.model_validate_json(job["spec"])
                    )
                )
                state, index, error = "succeeded", result["id"], None
            except Exception as exc:
                state, index, error = (
                    "failed",
                    None,
                    exc.detail
                    if isinstance(exc, HTTPException)
                    else "Indexing failed. Verify services and retry.",
                )
            with storage.connection() as db:
                db.execute(
                    "UPDATE background_jobs SET state=?,index_id=?,error=? WHERE id=?",
                    (state, index, error, identifier),
                )
    except Timeout:
        return


@worker_ready.connect
def reconcile(**kwargs):
    storage = Storage(Path(os.getenv("MODELDOCK_DATA_DIR", ".modeldock")))
    if storage.state() != "login":
        return
    with storage.connection() as db:
        exists = db.has_table("background_jobs")
        if exists:
            ids = [
                r[0]
                for r in db.execute(
                    "SELECT id FROM background_jobs WHERE state IN ('queued','running')"
                )
            ]
        else:
            ids = []
    for identifier in ids:
        process.delay(identifier)
