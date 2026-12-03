import io
import json
import tempfile
import unittest
from pathlib import Path

from fastapi.testclient import TestClient
from modeldock.api import create_app
from test_foundation import HEADERS, OWNER


class WorkspaceTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.client = TestClient(
            create_app(self.root),
            base_url="http://localhost/api/v1/",
            client=("127.0.0.1", 12345),
            headers=HEADERS,
        )
        self.client.post("setup/initialize")
        self.client.post("setup/owner", json=OWNER)
        self.assertEqual(self.client.get("connections").status_code, 401)
        self.client.post("auth/login", json=OWNER)

    def test_credentials_and_destination_policy(self):
        data = {
            "name": "Local inference",
            "protocol": "ollama",
            "url": "http://127.0.0.1:11434",
            "key": "test-secret-12345",
        }
        self.assertEqual(self.client.post("connections", json=data).status_code, 200)
        self.assertNotIn(data["key"], self.client.get("connections").text)
        self.assertNotIn(
            data["key"].encode(), (self.root / "modeldock.sqlite3").read_bytes()
        )
        self.assertEqual(
            self.client.post(
                "connections", json={**data, "url": "http://unknown.invalid"}
            ).status_code,
            422,
        )

    def test_duplicate_upload_and_dataset_validation(self):
        c = self.client
        for _ in range(2):
            self.assertEqual(
                c.post(
                    "library/knowledge",
                    files={"file": ("notes.md", b"Verified source material.")},
                ).status_code,
                200,
            )
        docs = c.get("library/knowledge").json()
        self.assertEqual(len(docs), 1)
        self.assertEqual(
            c.get("library/knowledge/" + docs[0]["id"]).json()["samples"][0]["page"], 1
        )
        self.assertEqual(
            c.post(
                "library/training", files={"file": ("bad.jsonl", b"{}")}
            ).status_code,
            422,
        )
        rows = "\n".join(
            json.dumps({"instruction": x, "output": x}) for x in ("hello", "world")
        )
        data = c.post(
            "library/training", files={"file": ("examples.jsonl", rows.encode())}
        ).json()
        self.assertEqual(data["count"], 2)
        self.assertEqual(
            c.post("training/jobs", json={"dataset": data["id"]}).status_code, 409
        )

    def test_workflow_versions_and_cycle_rejection(self):
        c = self.client
        cid = c.post(
            "connections",
            json={
                "name": "Local",
                "protocol": "ollama",
                "url": "http://127.0.0.1:11434",
            },
        ).json()["id"]
        nodes = ["input", "prompt", "model", "output"]
        graph = {
            "name": "Test",
            "model": "test",
            "connection": cid,
            "nodes": [{"id": n, "x": i * 20, "y": 0} for i, n in enumerate(nodes)],
            "edges": list(zip(nodes, nodes[1:])),
        }
        one = c.post("flows", json=graph).json()
        two = c.post(
            "flows",
            json={**graph, "workflow": one["workflow"], "instruction": "Updated"},
        ).json()
        self.assertEqual(two["version"], 2)
        self.assertEqual(c.get("flows/" + one["id"]).json()["instruction"], "")
        self.assertEqual(c.get("flows").json()[0]["id"], two["id"])
        graph["edges"][-1] = ("model", "input")
        self.assertEqual(c.post("flows", json=graph).status_code, 422)
