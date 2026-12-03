"""Import public, text-based datasets through the Hugging Face Dataset Viewer."""

import asyncio
import json
import re
from urllib.parse import urlsplit

import httpx
from fastapi import HTTPException
from pydantic import BaseModel, Field

VIEWER = "https://datasets-server.huggingface.co"
MAX_BYTES = 4 * 1024 * 1024
SEGMENT = r"[A-Za-z0-9][A-Za-z0-9_.-]*"


class Source(BaseModel):
    url: str = Field(min_length=1, max_length=1000)

    def dataset(self):
        try:
            parts = urlsplit(self.url.strip())
        except ValueError:
            raise HTTPException(422, "Enter a Hugging Face dataset page URL.") from None
        match = re.fullmatch(
            rf"/datasets/({SEGMENT}/{SEGMENT})(?:/(?:viewer|tree|blob)(?:/[^?#]*)?)?/?",
            parts.path,
        )
        if parts.scheme != "https" or parts.netloc != "huggingface.co" or not match:
            raise HTTPException(
                422,
                "Use an HTTPS dataset link from huggingface.co/datasets/owner/name.",
            )
        return match[1]


class Split(Source):
    config: str = Field(min_length=1, max_length=200)
    split: str = Field(min_length=1, max_length=200)


class ImportDataset(Split):
    count: int = Field(default=100, ge=2, le=1000)
    instruction: str = Field(min_length=1, max_length=200)
    output: str = Field(min_length=1, max_length=200)
    input: str = Field(default="", max_length=200)


async def query(client, route, params):
    try:
        async with client.stream(
            "GET", VIEWER + "/" + route, params=params
        ) as response:
            if response.status_code in (401, 403, 404):
                raise HTTPException(
                    422,
                    "Dataset or split unavailable. Choose a public dataset with Dataset Viewer enabled.",
                )
            response.raise_for_status()
            raw = bytearray()
            async for chunk in response.aiter_bytes(chunk_size=65536):
                raw.extend(chunk)
                if len(raw) > MAX_BYTES:
                    raise HTTPException(
                        413,
                        "Hugging Face returned an oversized page of rows. Use a text-only dataset or upload JSONL.",
                    )
        result = json.loads(raw)
        if isinstance(result, dict):
            return result
    except httpx.TimeoutException:
        raise HTTPException(504, "Hugging Face timed out. Try again.") from None
    except (httpx.HTTPError, ValueError):
        pass
    raise HTTPException(
        502,
        "Hugging Face Dataset Viewer could not fulfill the request. Check the dataset page and try again.",
    )


def register_huggingface(router, save):
    @router.post("/training/huggingface/splits")
    async def splits(source: Source):
        dataset = source.dataset()
        async with httpx.AsyncClient(timeout=10, trust_env=False) as client:
            data = await query(client, "splits", {"dataset": dataset})
        items = [
            {"config": row["config"], "split": row["split"]}
            for row in data.get("splits", [])
            if isinstance(row, dict)
            and isinstance(row.get("config"), str)
            and isinstance(row.get("split"), str)
        ]
        if not items:
            raise HTTPException(422, "No ready splits were found in this dataset.")
        return {"splits": items}

    @router.post("/training/huggingface/columns")
    async def columns(source: Split):
        async with httpx.AsyncClient(timeout=10, trust_env=False) as client:
            data = await query(
                client,
                "rows",
                {
                    "dataset": source.dataset(),
                    "config": source.config,
                    "split": source.split,
                    "offset": 0,
                    "length": 1,
                },
            )
        rows = data.get("rows") or []
        sample = rows[0]["row"] if rows else {}
        return {
            "columns": [
                field for field, value in sample.items() if isinstance(value, str)
            ]
        }

    @router.post("/training/huggingface/import")
    async def import_dataset(source: ImportDataset):
        from .library import training_rows

        dataset = source.dataset()
        raw = bytearray()
        params = {"dataset": dataset, "config": source.config, "split": source.split}
        try:
            async with (
                asyncio.timeout(40),
                httpx.AsyncClient(timeout=10, trust_env=False) as client,
            ):
                for offset in range(0, source.count, 50):
                    length = min(50, source.count - offset)
                    data = await query(
                        client, "rows", {**params, "offset": offset, "length": length}
                    )
                    rows = data.get("rows") or []
                    for entry in rows[:length]:
                        row = entry["row"]
                        if not isinstance(row, dict):
                            raise HTTPException(
                                502, "Hugging Face returned an invalid row."
                            )
                        normalized = {
                            "instruction": row.get(source.instruction),
                            "output": row.get(source.output),
                            "input": row.get(source.input) if source.input else "",
                        }
                        raw.extend(
                            json.dumps(normalized, ensure_ascii=False).encode("utf-8")
                            + b"\n"
                        )
                        if len(raw) > MAX_BYTES:
                            raise HTTPException(
                                413,
                                "The selected rows exceed 4 MiB. Import fewer rows.",
                            )
                    if len(rows) < length:
                        break
        except TimeoutError:
            raise HTTPException(
                504, "The import timed out. Import fewer rows or try again."
            ) from None
        try:
            records = training_rows(raw)
        except ValueError as error:
            raise HTTPException(422, str(error)) from None
        filename = f"{dataset} · {source.config}/{source.split}"[:200]
        return save("training", filename, bytes(raw), records)
