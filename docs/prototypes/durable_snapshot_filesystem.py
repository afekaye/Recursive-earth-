"""POSIX-oriented crash-safe snapshot replacement prototype.

This is an isolated prototype, not a production storage adapter. It uses immutable
snapshot files plus an atomically replaced manifest so the previous committed
snapshot remains available until the new manifest is durable.
"""
from __future__ import annotations

import hashlib
import json
import os
import tempfile
from pathlib import Path
from typing import Callable, Optional


class SnapshotError(RuntimeError):
    pass


class SnapshotQuarantined(SnapshotError):
    pass


def _canonical_json(value: object) -> bytes:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")


def _sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _fsync_dir(directory: Path) -> None:
    fd = os.open(str(directory), os.O_RDONLY | getattr(os, "O_DIRECTORY", 0))
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def _write_fsynced(path: Path, data: bytes, mode: int = 0o600) -> None:
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL
    fd = os.open(str(path), flags, mode)
    try:
        view = memoryview(data)
        while view:
            written = os.write(fd, view)
            if written <= 0:
                raise SnapshotError("short write while persisting snapshot data")
            view = view[written:]
        os.fsync(fd)
    finally:
        os.close(fd)


class DurableSnapshotStore:
    """Single-writer filesystem prototype; caller must provide external locking."""

    def __init__(self, directory: str | Path, fault: Optional[Callable[[str], None]] = None):
        self.root = Path(directory)
        self.root.mkdir(parents=True, exist_ok=True)
        self.fault = fault or (lambda _point: None)
        self.manifest_path = self.root / "CURRENT.json"
        self.txn_path = self.root / "INSTALLING.json"

    def _point(self, name: str) -> None:
        self.fault(name)

    def _read_manifest(self) -> dict:
        try:
            raw = self.manifest_path.read_bytes()
            manifest = json.loads(raw)
            if not isinstance(manifest, dict) or set(manifest) != {"sequence", "snapshot", "sha256", "manifest_sha256"}:
                raise ValueError("manifest schema mismatch")
            unsigned = {k: manifest[k] for k in ("sequence", "snapshot", "sha256")}
            if manifest["manifest_sha256"] != _sha(_canonical_json(unsigned)):
                raise ValueError("manifest digest mismatch")
            if not isinstance(manifest["sequence"], int) or manifest["sequence"] < 0:
                raise ValueError("invalid sequence")
            name = manifest["snapshot"]
            if not isinstance(name, str) or Path(name).name != name or not name.startswith("snapshot-"):
                raise ValueError("invalid snapshot filename")
            return manifest
        except Exception as exc:
            raise SnapshotQuarantined(f"committed manifest cannot be trusted: {exc}") from exc

    def _read_committed(self) -> tuple[dict, bytes]:
        manifest = self._read_manifest()
        try:
            data = (self.root / manifest["snapshot"]).read_bytes()
        except OSError as exc:
            raise SnapshotQuarantined(f"committed snapshot is unavailable: {exc}") from exc
        if _sha(data) != manifest["sha256"]:
            raise SnapshotQuarantined("committed snapshot digest mismatch")
        return manifest, data

    def initialize(self, data: bytes = b"") -> dict:
        if self.manifest_path.exists():
            raise SnapshotError("store already initialized")
        return self.install(data, sequence=0)

    def install(self, data: bytes, sequence: int) -> dict:
        if not isinstance(data, bytes):
            raise TypeError("snapshot data must be bytes")
        if self.manifest_path.exists():
            old, _ = self._read_committed()
            if sequence <= old["sequence"]:
                raise SnapshotError("sequence must advance beyond committed snapshot")
        elif sequence != 0:
            raise SnapshotError("first snapshot must use sequence zero")

        digest = _sha(data)
        filename = f"snapshot-{sequence}-{digest}.bin"
        snapshot_final = self.root / filename
        snapshot_tmp = self.root / (filename + ".tmp")
        manifest_unsigned = {"sequence": sequence, "snapshot": filename, "sha256": digest}
        manifest = dict(manifest_unsigned)
        manifest["manifest_sha256"] = _sha(_canonical_json(manifest_unsigned))
        manifest_bytes = _canonical_json(manifest)
        manifest_tmp = self.root / "CURRENT.json.tmp"
        txn_bytes = _canonical_json({"sequence": sequence, "snapshot": filename, "sha256": digest})

        if self.txn_path.exists() or snapshot_tmp.exists() or manifest_tmp.exists():
            raise SnapshotError("unfinished transaction exists; recover before installing")
        _write_fsynced(self.txn_path, txn_bytes)
        self._point("after_transaction_fsync")
        _fsync_dir(self.root)
        self._point("after_transaction_directory_fsync")

        _write_fsynced(snapshot_tmp, data)
        self._point("after_snapshot_file_fsync")
        os.replace(snapshot_tmp, snapshot_final)
        self._point("after_snapshot_replace")
        _fsync_dir(self.root)
        self._point("after_snapshot_directory_fsync")

        _write_fsynced(manifest_tmp, manifest_bytes)
        self._point("after_manifest_file_fsync")
        os.replace(manifest_tmp, self.manifest_path)
        self._point("after_manifest_replace")
        _fsync_dir(self.root)
        self._point("after_manifest_directory_fsync")

        self.txn_path.unlink(missing_ok=True)
        _fsync_dir(self.root)
        self._point("after_transaction_cleanup")
        return manifest

    def recover(self) -> tuple[dict, bytes]:
        # The manifest is the commit point. Never promote a candidate merely because
        # a transaction marker exists; only a valid durable CURRENT manifest commits it.
        if self.manifest_path.exists():
            manifest, data = self._read_committed()
        else:
            raise SnapshotQuarantined("no committed manifest exists; manual trusted restore required")

        if self.txn_path.exists():
            try:
                txn = json.loads(self.txn_path.read_bytes())
                expected = {"sequence": manifest["sequence"], "snapshot": manifest["snapshot"], "sha256": manifest["sha256"]}
                if txn == expected:
                    # Manifest replacement happened; commit is valid. Remove stale marker.
                    self.txn_path.unlink()
                    _fsync_dir(self.root)
                else:
                    # A previous committed manifest remains authoritative. Remove only
                    # the uncommitted candidate files named by a well-formed marker.
                    candidate = txn.get("snapshot") if isinstance(txn, dict) else None
                    if isinstance(candidate, str) and Path(candidate).name == candidate and candidate.startswith("snapshot-") and candidate != manifest["snapshot"]:
                        (self.root / candidate).unlink(missing_ok=True)
                    (self.root / (str(candidate) + ".tmp")).unlink(missing_ok=True) if isinstance(candidate, str) and Path(candidate).name == candidate else None
                    self.txn_path.unlink()
                    _fsync_dir(self.root)
            except SnapshotQuarantined:
                raise
            except Exception as exc:
                raise SnapshotQuarantined(f"transaction marker is malformed; preserve evidence: {exc}") from exc
        # Orphan temporary files are never considered committed; remove only known temp names.
        for path in self.root.glob("snapshot-*.bin.tmp"):
            path.unlink(missing_ok=True)
        (self.root / "CURRENT.json.tmp").unlink(missing_ok=True)
        _fsync_dir(self.root)
        return manifest, data
