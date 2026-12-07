"""POSIX advisory-lock plus durable fencing-token prototype.

Cooperating writers must acquire this lock before reading or mutating shared state,
and hold it through the commit point. This is not a distributed consensus protocol.
"""
from __future__ import annotations
import fcntl
import json
import os
import secrets
from pathlib import Path
from typing import Optional

class FenceError(RuntimeError):
    pass

class WriterFence:
    def __init__(self, directory: str | Path):
        self.root = Path(directory)
        self.root.mkdir(parents=True, exist_ok=True)
        self.lock_path = self.root / "WRITER.lock"
        self.epoch_path = self.root / "WRITER.epoch"
        self.fd: Optional[int] = None
        self.epoch: Optional[int] = None
        self.nonce: Optional[str] = None

    def acquire(self, blocking: bool = False) -> int:
        if self.fd is not None:
            raise FenceError("fence object already holds a lock")
        fd = os.open(str(self.lock_path), os.O_RDWR | os.O_CREAT, 0o600)
        flags = fcntl.LOCK_EX | (0 if blocking else fcntl.LOCK_NB)
        try:
            fcntl.flock(fd, flags)
        except BlockingIOError as exc:
            os.close(fd)
            raise FenceError("another writer holds the filesystem lock") from exc
        self.fd = fd
        try:
            previous = self._read_epoch()
            self.epoch = previous + 1
            self.nonce = secrets.token_hex(16)
            self._persist_epoch({"epoch": self.epoch, "nonce": self.nonce})
            self.assert_current()
            return self.epoch
        except Exception:
            self.release()
            raise

    def _read_epoch(self) -> int:
        if not self.epoch_path.exists():
            return 0
        try:
            record = json.loads(self.epoch_path.read_bytes())
            if not isinstance(record, dict) or type(record.get("epoch")) is not int or record["epoch"] < 0:
                raise ValueError("invalid epoch record")
            if not isinstance(record.get("nonce"), str) or len(record["nonce"]) != 32:
                raise ValueError("invalid epoch nonce")
            return record["epoch"]
        except Exception as exc:
            raise FenceError(f"durable fencing record is corrupt; refuse writer admission: {exc}") from exc

    def _persist_epoch(self, record: dict) -> None:
        temp = self.root / "WRITER.epoch.tmp"
        if temp.exists():
            raise FenceError("stale epoch temporary file; recovery required")
        data = json.dumps(record, sort_keys=True, separators=(",", ":")).encode()
        fd = os.open(str(temp), os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        try:
            view = memoryview(data)
            while view:
                n = os.write(fd, view)
                if n <= 0:
                    raise FenceError("short write persisting fencing epoch")
                view = view[n:]
            os.fsync(fd)
        finally:
            os.close(fd)
        os.replace(temp, self.epoch_path)
        dfd = os.open(str(self.root), os.O_RDONLY | getattr(os, "O_DIRECTORY", 0))
        try:
            os.fsync(dfd)
        finally:
            os.close(dfd)

    def assert_current(self) -> None:
        if self.fd is None or self.epoch is None or self.nonce is None:
            raise FenceError("writer does not hold an active fence")
        try:
            fcntl.flock(self.fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as exc:
            raise FenceError("writer lock is no longer held") from exc
        try:
            record = json.loads(self.epoch_path.read_bytes())
        except Exception as exc:
            raise FenceError(f"fencing record unavailable: {exc}") from exc
        if record != {"epoch": self.epoch, "nonce": self.nonce}:
            raise FenceError("stale writer token; operation denied")

    def release(self) -> None:
        if self.fd is not None:
            try:
                fcntl.flock(self.fd, fcntl.LOCK_UN)
            finally:
                os.close(self.fd)
                self.fd = None
                self.epoch = None
                self.nonce = None

    def __enter__(self):
        self.acquire()
        return self

    def __exit__(self, exc_type, exc, tb):
        self.release()
        return False
