"""Bounded extraction, chunk previews, and training dataset inspection."""

import hashlib
import io
import json
import zipfile
from pathlib import Path

from fastapi import File, HTTPException, UploadFile

LIMIT = 4 * 1024 * 1024


def extract(name, raw):
    suffix = Path(name).suffix.lower()
    if suffix in {".txt", ".md"}:
        pages = [raw.decode("utf-8-sig")]
    elif suffix == ".pdf":
        from pypdf import PdfReader

        pdf = PdfReader(io.BytesIO(raw))
        if pdf.is_encrypted or len(pdf.pages) > 100:
            raise ValueError("Use an unencrypted PDF of up to 100 pages.")
        pages = [p.extract_text() or "" for p in pdf.pages]
    elif suffix == ".docx":
        from docx import Document

        with zipfile.ZipFile(io.BytesIO(raw)) as archive:
            if sum(x.file_size for x in archive.infolist()) > 16 * LIMIT:
                raise ValueError("Document is too large after decompression.")
        pages = ["\n".join(p.text for p in Document(io.BytesIO(raw)).paragraphs)]
    else:
        raise ValueError("Choose PDF, TXT, Markdown, or DOCX.")
    if sum(map(len, pages)) > 1_000_000:
        raise ValueError("Extracted text exceeds one million characters.")
    from langchain_text_splitters import RecursiveCharacterTextSplitter

    splitter = RecursiveCharacterTextSplitter(chunk_size=900, chunk_overlap=120)
    chunks = [
        {"page": i, "text": part}
        for i, page in enumerate(pages, 1)
        for part in splitter.split_text(page)
    ]
    if not chunks:
        raise ValueError("No selectable text found. Scanned PDFs require OCR.")
    return chunks


def training_rows(raw):
    rows = []
    for i, line in enumerate(raw.decode("utf-8-sig").splitlines(), 1):
        if not line.strip():
            continue
        try:
            record = json.loads(line)
            if not isinstance(record, dict) or not all(
                isinstance(record.get(k), str) and record[k].strip()
                for k in ("instruction", "output")
            ):
                raise ValueError
            if not isinstance(record.get("input", ""), str):
                raise ValueError
            rows.append(
                {k: record.get(k, "") for k in ("instruction", "input", "output")}
            )
        except (ValueError, TypeError):
            raise ValueError(
                f"Row {i} needs instruction and output strings, with an optional input string."
            ) from None
    if len(rows) < 2:
        raise ValueError("Provide at least two examples for training and evaluation.")
    return rows


def register_library(router, storage):
    def kind(area):
        if area not in {"knowledge", "training"}:
            raise HTTPException(404)
        return area

    def save(area, name, raw, records):
        identifier = hashlib.sha256(raw).hexdigest()
        with storage.connection() as db:
            db.execute(
                "INSERT INTO assets VALUES (?,?,?,?,?,?) ON CONFLICT(area,id) DO NOTHING",
                (area, identifier, name, len(records), json.dumps(records), raw),
            )
        return {"id": identifier, "count": len(records)}

    @router.get("/library/{area}")
    def listing(area: str):
        with storage.connection() as db:
            return [
                dict(r)
                for r in db.execute(
                    "SELECT id,name,count FROM assets WHERE area=? ORDER BY name",
                    (kind(area),),
                )
            ]

    @router.get("/library/{area}/{identifier}")
    def preview(area: str, identifier: str):
        with storage.connection() as db:
            row = db.execute(
                "SELECT content FROM assets WHERE area=? AND id=?",
                (kind(area), identifier),
            ).fetchone()
            if not row:
                raise HTTPException(404, "File unavailable.")
            return {"samples": json.loads(row[0])[:8]}

    @router.post("/library/{area}")
    def upload(area: str, file: UploadFile = File(...)):
        kind(area)
        raw = file.file.read(LIMIT + 1)
        if len(raw) > LIMIT:
            raise HTTPException(413, "Choose a file smaller than 4 MiB.")
        name = (file.filename or "document").replace("\\", "/").split("/")[-1][:200]
        try:
            records = extract(name, raw) if area == "knowledge" else training_rows(raw)
        except ValueError as error:
            raise HTTPException(422, str(error)[:180]) from None
        except Exception:
            raise HTTPException(422, "This document could not be parsed.") from None
        return save(area, name, raw, records)

    from .huggingface import register_huggingface

    register_huggingface(router, save)
