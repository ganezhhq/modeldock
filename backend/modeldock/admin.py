"""Local administrative password reset for an existing installation."""

import argparse
import getpass
import os
from pathlib import Path

from argon2 import PasswordHasher
from .storage import Storage


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("command", choices=["reset-password"])
    parser.parse_args()
    storage = Storage(Path(os.getenv("MODELDOCK_DATA_DIR", ".modeldock")))
    if storage.state() != "login":
        raise SystemExit(
            "Restore the existing installation before resetting the owner password."
        )
    password = getpass.getpass("New owner password (12–256 characters): ")
    if (
        not 12 <= len(password) <= 256
        or getpass.getpass("Confirm password: ") != password
    ):
        raise SystemExit("Passwords must match and meet the length requirement.")
    with storage.connection() as db:
        db.begin_write()
        if (
            db.execute(
                "UPDATE users SET password_hash=? WHERE id=1",
                (PasswordHasher().hash(password),),
            ).rowcount
            != 1
        ):
            raise SystemExit("Existing owner missing.")
        db.execute("DELETE FROM sessions")
    print("Password updated. Sign in again on each device.")


if __name__ == "__main__":
    main()
