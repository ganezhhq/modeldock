import sqlite3
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient
from modeldock.api import create_app
from modeldock.storage import Storage

HEADERS = {"origin": "http://localhost:3000", "x-modeldock-request": "1"}
OWNER = {
    "username": "owner",
    "display_name": "Test Owner",
    "password": "local-test-password",
    "confirmation": "local-test-password",
}


class FoundationTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.client = self.new_client()

    def new_client(self):
        return TestClient(
            create_app(self.root),
            base_url="http://localhost/api/v1/",
            client=("127.0.0.1", 12345),
            headers=HEADERS,
        )

    def test_lifecycle(self):
        c = self.client
        self.assertEqual(c.get("setup/status").json()["state"], "storage")
        self.assertEqual(c.post("setup/test").status_code, 200)
        self.assertFalse((self.root / "modeldock.sqlite3").exists())
        self.assertEqual(c.post("setup/initialize").json()["state"], "owner")
        self.assertEqual(c.get("auth/me").status_code, 401)
        with ThreadPoolExecutor(2) as pool:
            results = list(
                pool.map(
                    lambda _: (
                        self.new_client().post("setup/owner", json=OWNER).status_code
                    ),
                    range(2),
                )
            )
        self.assertEqual(sorted(results), [200, 409])
        c = self.new_client()
        self.assertEqual(c.get("setup/status").json()["state"], "login")
        self.assertEqual(c.post("auth/login", json=OWNER).status_code, 200)
        token = c.cookies.get("modeldock_session")
        self.assertEqual(c.get("auth/me").json(), {"display_name": "Test Owner"})
        self.assertEqual(c.post("auth/logout").status_code, 200)
        c.cookies.set("modeldock_session", token)
        self.assertEqual(c.get("auth/me").status_code, 401)
        c.post("auth/login", json=OWNER)
        with sqlite3.connect(self.root / "modeldock.sqlite3") as db:
            db.execute("UPDATE sessions SET expires=0")
        db.close()
        self.assertEqual(c.get("auth/me").status_code, 401)
        (self.root / "modeldock.sqlite3").rename(self.root / "original.db")
        self.assertEqual(c.get("setup/status").json()["state"], "recovery")
        self.assertEqual(c.post("setup/initialize").status_code, 409)
        self.assertFalse((self.root / "modeldock.sqlite3").exists())

    def test_interrupted_initialization(self):
        with patch.object(Storage, "create_schema", side_effect=OSError):
            self.assertEqual(self.client.post("setup/initialize").status_code, 503)
        self.assertEqual(
            self.new_client().get("setup/status").json()["state"], "initializing"
        )
        self.assertEqual(
            self.new_client().post("setup/initialize").json()["state"], "owner"
        )

    def test_rejects_foreign_origin_and_missing_csrf_header(self):
        for headers in ({"origin": "https://example.org"}, {"x-modeldock-request": ""}):
            self.assertEqual(
                self.client.post("setup/initialize", headers=headers).status_code, 403
            )
        self.assertFalse((self.root / "installation.json").exists())
