"""Paths and snapshot persistence for Docker thread workspaces."""

import json
import re
from pathlib import Path
from tempfile import NamedTemporaryFile

WORKSPACE_ROOT = Path("/workspace")
SOURCE_PDF = "source.pdf"
SOURCE_MARKDOWN = ".source.md"
UUID_PATTERN = re.compile(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}")


def thread_directory(root: Path, thread_id: str, *, create: bool = True) -> Path:
    if not isinstance(thread_id, str) or not UUID_PATTERN.fullmatch(thread_id):
        raise ValueError("A canonical thread UUID is required for workspace access.")
    directory = root.resolve() / thread_id
    if directory.resolve() != directory:
        raise ValueError("Invalid thread workspace path.")
    if create:
        directory.mkdir(parents=True, exist_ok=True)
    return directory


def write_snapshot(root: Path, thread_id: str, referral: dict) -> None:
    directory = thread_directory(root, thread_id)
    with NamedTemporaryFile(dir=directory, delete=False) as handle:
        staged = Path(handle.name)
        try:
            handle.write(json_bytes(referral))
            handle.close()
            staged.replace(directory / f"{thread_id}.json")
        finally:
            staged.unlink(missing_ok=True)


def json_bytes(value: dict) -> bytes:
    return (
        json.dumps(value, ensure_ascii=False, indent=2, allow_nan=False) + "\n"
    ).encode()
