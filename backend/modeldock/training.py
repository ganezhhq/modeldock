"""Local single-GPU training runner. Run python -m modeldock.training on the training host."""

import json
import math
import os
import shutil
import subprocess
import time
from importlib import metadata
from pathlib import Path
from uuid import UUID, uuid4

from fastapi import HTTPException
from filelock import FileLock
from pydantic import BaseModel

from .storage import Storage


class Job(BaseModel):
    dataset: str


LOG_LIMIT = 16 * 1024
METRIC_FIELDS = (
    "current_steps",
    "total_steps",
    "loss",
    "eval_loss",
    "epoch",
    "percentage",
)


def read_tail(path):
    try:
        with path.open("rb") as stream:
            size = stream.seek(0, os.SEEK_END)
            stream.seek(max(0, size - LOG_LIMIT))
            raw = stream.read(LOG_LIMIT)
    except FileNotFoundError:
        return "", False
    return raw.decode("utf8", errors="replace"), size > LOG_LIMIT


def latest_metrics(path):
    tail, truncated = read_tail(path)
    lines = tail.splitlines()
    metrics = {}
    for line in reversed(lines[1:] if truncated else lines):
        try:
            record = json.loads(line)
        except ValueError:
            continue
        if not isinstance(record, dict):
            continue
        for field in METRIC_FIELDS:
            value = record.get(field)
            if (
                field not in metrics
                and type(value) in (float, int)
                and abs(value) <= 1e20
                and math.isfinite(value)
            ):
                metrics[field] = value
    return metrics


def register_training(router, storage):
    @router.get("/training/runner")
    def status():
        with storage.connection() as db:
            runner = db.execute(
                "SELECT model,seen FROM training_runner WHERE id=1"
            ).fetchone()
            jobs = [
                dict(r)
                for r in db.execute(
                    "SELECT j.id,j.state,j.created,a.name AS dataset_name FROM training_jobs j "
                    "LEFT JOIN assets a ON a.area='training' AND a.id=j.dataset "
                    "ORDER BY j.created DESC LIMIT 50"
                )
            ]
        return {
            "ready": bool(runner and time.time() - runner["seen"] < 30),
            "model": runner["model"] if runner else "",
            "jobs": jobs,
        }

    @router.get("/training/jobs/{identifier}")
    def detail(identifier: UUID):
        with storage.connection() as db:
            job = db.execute(
                "SELECT j.id,j.state,j.created,a.name AS dataset_name FROM training_jobs j "
                "LEFT JOIN assets a ON a.area='training' AND a.id=j.dataset WHERE j.id=?",
                (str(identifier),),
            ).fetchone()
        if not job:
            raise HTTPException(404, "Training job unavailable.")

        root = (storage.root / "runs").resolve()
        directory = root / str(identifier)

        def run_file(relative_path):
            path = (directory / relative_path).resolve()
            if not path.is_relative_to(directory) or not path.is_relative_to(root):
                raise HTTPException(404, "Training output unavailable.")
            return path

        log, truncated = read_tail(run_file("training.log"))
        metrics = latest_metrics(run_file("adapter/trainer_log.jsonl"))
        artifacts = []
        if job["state"] == "succeeded":
            for name in (
                "adapter_config.json",
                "adapter_model.safetensors",
                "adapter_model.bin",
            ):
                artifact = run_file("adapter/" + name)
                if artifact.is_file():
                    artifacts.append({"name": name, "bytes": artifact.stat().st_size})
        return {
            **dict(job),
            "log": log,
            "truncated": truncated,
            "metrics": metrics,
            "artifacts": artifacts,
        }

    @router.post("/training/jobs")
    def submit(job: Job):
        if not status()["ready"]:
            raise HTTPException(409, "Start the local training runner first.")
        identifier = str(uuid4())
        with storage.connection() as db:
            if not db.execute(
                "SELECT 1 FROM assets WHERE area='training' AND id=?", (job.dataset,)
            ).fetchone():
                raise HTTPException(404, "Training dataset unavailable.")
            db.execute(
                "INSERT INTO training_jobs VALUES (?,?,?,?)",
                (identifier, job.dataset, "queued", time.time()),
            )
        return {"id": identifier}

    @router.post("/training/jobs/{identifier}/cancel")
    def cancel(identifier: str):
        with storage.connection() as db:
            changed = db.execute(
                "UPDATE training_jobs SET state=CASE state WHEN 'queued' THEN 'cancelled' ELSE 'cancel_requested' END WHERE id=? AND state IN ('queued','running')",
                (identifier,),
            ).rowcount
        if not changed:
            raise HTTPException(409, "Job is no longer active.")
        return {"id": identifier}


def run_job(storage, job, weights, cli, heartbeat):
    directory = storage.root / "runs" / job["id"]
    directory.mkdir(parents=True)
    with storage.connection() as db:
        rows = json.loads(
            db.execute(
                "SELECT content FROM assets WHERE area='training' AND id=?",
                (job["dataset"],),
            ).fetchone()[0]
        )
    (directory / "dataset.json").write_text(json.dumps(rows), encoding="utf8")
    (directory / "dataset_info.json").write_text(
        json.dumps(
            {
                "local": {
                    "file_name": "dataset.json",
                    "columns": {
                        "prompt": "instruction",
                        "query": "input",
                        "response": "output",
                    },
                }
            }
        ),
        encoding="utf8",
    )
    config = {
        "stage": "sft",
        "do_train": True,
        "model_name_or_path": str(weights),
        "trust_remote_code": False,
        "template": "qwen",
        "finetuning_type": "lora",
        "lora_target": "all",
        "dataset_dir": str(directory),
        "dataset": "local",
        "output_dir": str(directory / "adapter"),
        "per_device_train_batch_size": 1,
        "gradient_accumulation_steps": 4,
        "cutoff_len": 512,
        "val_size": max(1, len(rows) // 10),
        "eval_strategy": "epoch",
        "per_device_eval_batch_size": 1,
        "num_train_epochs": 1,
        "logging_steps": 1,
        "report_to": "none",
        "seed": 42,
    }
    config_file = directory / "train.yaml"
    # JSON is a YAML subset. All executable arguments are controlled by the runner.
    config_file.write_text(json.dumps(config), encoding="utf8")
    env = {
        **os.environ,
        "HF_HUB_OFFLINE": "1",
        "WANDB_DISABLED": "true",
        "DISABLE_VERSION_CHECK": "1",
    }
    with (directory / "training.log").open("wb") as log:
        child = subprocess.Popen(
            [cli, "train", str(config_file)],
            stdout=log,
            stderr=subprocess.STDOUT,
            env=env,
            cwd=directory,
        )
        try:
            while child.poll() is None:
                heartbeat()
                with storage.connection() as db:
                    state = db.execute(
                        "SELECT state FROM training_jobs WHERE id=?", (job["id"],)
                    ).fetchone()[0]
                if state == "cancel_requested":
                    return "cancelled"
                time.sleep(2)
            if (
                child.returncode == 0
                and (directory / "adapter/adapter_config.json").is_file()
                and any(
                    (directory / "adapter" / name).is_file()
                    for name in ("adapter_model.safetensors", "adapter_model.bin")
                )
            ):
                return "succeeded"
            return "failed"
        finally:
            if child.poll() is None:
                child.terminate()
                try:
                    child.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    child.kill()
                    child.wait()


def main():
    import torch

    if not torch.cuda.is_available():
        raise SystemExit("CUDA GPU required for the local LoRA preset.")
    cli = shutil.which("llamafactory-cli")
    weights = Path(os.environ["MODELDOCK_TRAINING_MODEL"]).resolve(strict=True)
    if (
        not cli
        or json.loads((weights / "config.json").read_text())["model_type"] != "qwen2"
    ):
        raise SystemExit(
            "Install LlamaFactory and configure local Qwen2-family base weights."
        )
    version = metadata.version("llamafactory")
    if version != os.environ.get("MODELDOCK_LF_VERSION"):
        raise SystemExit(
            "Set MODELDOCK_LF_VERSION to the approved installed LlamaFactory version."
        )
    storage = Storage(Path(os.getenv("MODELDOCK_DATA_DIR", ".modeldock")))
    if storage.state() != "login":
        raise SystemExit("Complete ModelDock setup first.")

    def heartbeat():
        with storage.connection() as db:
            db.execute(
                "INSERT INTO training_runner VALUES (1,?,?) ON CONFLICT(id) DO UPDATE SET model=excluded.model,seen=excluded.seen",
                (weights.name, time.time()),
            )

    with FileLock(storage.root / "runner.lock", timeout=0):
        with storage.connection() as db:
            db.execute(
                "UPDATE training_jobs SET state='interrupted' WHERE state IN ('running','cancel_requested')"
            )
        while True:
            heartbeat()
            with storage.connection() as db:
                db.begin_write()
                job = db.execute(
                    "SELECT * FROM training_jobs WHERE state='queued' ORDER BY created LIMIT 1"
                ).fetchone()
                if job:
                    db.execute(
                        "UPDATE training_jobs SET state='running' WHERE id=?",
                        (job["id"],),
                    )
            if job:
                try:
                    state = run_job(storage, job, weights, cli, heartbeat)
                except Exception:
                    state = "failed"
                with storage.connection() as db:
                    db.execute(
                        "UPDATE training_jobs SET state=? WHERE id=?",
                        (state, job["id"]),
                    )
            else:
                time.sleep(2)


if __name__ == "__main__":
    main()
