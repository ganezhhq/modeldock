import json
from typing import Literal
from uuid import UUID
from urllib.parse import quote

from fastapi import HTTPException
from pydantic import BaseModel, Field, FiniteFloat


class Browse(BaseModel):
    collection: str = Field(min_length=1, max_length=200, pattern=r"^[a-zA-Z0-9_-]+$")
    offset: int | str | None = None
    vector: list[FiniteFloat] | None = Field(
        default=None, min_length=1, max_length=65536
    )


class Edit(BaseModel):
    operation: Literal[
        "create", "delete_collection", "upsert", "payload", "delete_point"
    ]
    collection: str = Field(min_length=1, max_length=200, pattern=r"^[a-zA-Z0-9_-]+$")
    dimension: int = Field(default=384, ge=1, le=65536)
    distance: Literal["Cosine", "Dot", "Euclid", "Manhattan"] = "Cosine"
    point: int | UUID | None = None
    vector: list[FiniteFloat] | None = Field(
        default=None, min_length=1, max_length=65536
    )
    payload: dict = Field(default_factory=dict)
    confirmation: str = ""


def register_vectors(router, find, client):
    @router.post("/vectors/{identifier}/points")
    async def points(identifier: str, data: Browse):
        row = find(identifier)
        if row["protocol"] != "qdrant":
            raise HTTPException(422, "Select a vector database.")
        path = "collections/" + quote(data.collection, safe="")
        async with client(row) as session:
            info = await session.get(path)
            info.raise_for_status()
            params = info.json()["result"]["config"]["params"]["vectors"]
            body = {"limit": 20, "with_payload": True, "with_vector": False}
            if data.vector is not None:
                if params.get("size") != len(data.vector):
                    raise HTTPException(
                        422,
                        "Enter a vector matching the collection dimension. Named-vector search requires a mapping.",
                    )
                body["query"] = data.vector
                route = "/points/query"
            else:
                body["offset"] = data.offset
                route = "/points/scroll"
            response = await session.post(path + route, json=body)
            response.raise_for_status()
            result = response.json()["result"]
            return {
                "points": [
                    {
                        "id": p["id"],
                        "payload": json.dumps(p.get("payload"), ensure_ascii=False)[
                            :2000
                        ],
                        "score": p.get("score"),
                    }
                    for p in result["points"]
                ],
                "next": result.get("next_page_offset"),
                "schema": params,
            }

    @router.post("/vectors/{identifier}/edit")
    async def edit(identifier: str, data: Edit):
        row = find(identifier)
        if row["protocol"] != "qdrant" or not row["manage_vectors"]:
            raise HTTPException(
                403, "Vector administration is disabled for this connection."
            )
        if data.collection.startswith("md_"):
            raise HTTPException(409, "Document indexes are managed through Knowledge.")
        if len(json.dumps(data.payload)) > 16000:
            raise HTTPException(422, "Payload exceeds 16 KB.")
        path = "collections/" + quote(data.collection, safe="")
        point = data.point if isinstance(data.point, int) else str(data.point)
        async with client(row) as session:
            if data.operation == "create":
                response = await session.put(
                    path,
                    json={
                        "vectors": {"size": data.dimension, "distance": data.distance}
                    },
                )
            elif data.operation == "delete_collection":
                if data.confirmation != data.collection:
                    raise HTTPException(422, "Type the collection name to confirm.")
                response = await session.delete(path)
            else:
                if data.point is None:
                    raise HTTPException(422, "Specify the point ID.")
                if data.operation == "delete_point":
                    if data.confirmation != str(point):
                        raise HTTPException(422, "Confirm the selected point ID.")
                    response = await session.post(
                        path + "/points/delete?wait=true", json={"points": [point]}
                    )
                elif data.operation == "payload":
                    response = await session.post(
                        path + "/points/payload?wait=true",
                        json={"points": [point], "payload": data.payload},
                    )
                else:
                    if not data.vector:
                        raise HTTPException(422, "Provide a vector to upsert.")
                    info = await session.get(path)
                    info.raise_for_status()
                    if len(data.vector) != info.json()["result"]["config"]["params"][
                        "vectors"
                    ].get("size"):
                        raise HTTPException(
                            422, "Vector dimension does not match this collection."
                        )
                    response = await session.put(
                        path + "/points?wait=true",
                        json={
                            "points": [
                                {
                                    "id": point,
                                    "vector": data.vector,
                                    "payload": data.payload,
                                }
                            ]
                        },
                    )
            response.raise_for_status()
        return {"operation": data.operation}
