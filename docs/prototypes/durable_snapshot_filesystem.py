"""POSIX-oriented crash-safe snapshot replacement prototype.

This is an isolated prototype, not a production storage adapter. It uses immutable
snapshot files plus an atomically replaced manifest so the previous committed
snapshot remains available until the new manifest is durable.
"""
from __future__ import annotations
import hashlib
import json
import os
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
    fd = os.open(str(path), os.O_WRONLY | os.O_CREAT | os.O_EXCL, mode)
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
            manifest = json.loads(self.manifest_path.read_bytes())
            if not isinstance(manifest, dict) or set(manifest) != {"sequence", "snapshot", "sha256", "manifest_sha256"}:
                raise ValueError("manifest schema mismatch")
            unsigned = {k: manifest[k] for k in ("sequence", "snapshot", "sha256")}
            if manifest["manifest_sha256"] != _sha(_canonical_json(unsigned)):
                raise ValueError("manifest digest mismatch")
            if type(manifest["sequence"]) is not int or manifest["sequence"] < 0:
                raise ValueError("invalid sequence")
            name = manifest["snapshot"]
            if not isinstance(name, str) or Path(name).name != name or not name.startswith("snapshot-"):
                raise ValueError("invalid snapshot filename")
            if not isinstance(manifest["sha256"], str) or len(manifest["sha256"]) != 64:
                raise ValueError("invalid snapshot digest")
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
        unsigned = {"sequence": sequence, "snapshot": filename, "sha256": digest}
        manifest = dict(unsigned)
        manifest["manifest_sha256"] = _sha(_canonical_json(unsigned))
        manifest_bytes = _canonical_json(manifest)
        manifest_tmp = self.root / "CURRENT.json.tmp"
        txn_bytes = _canonical_json(unsigned)
        if (self.txn_path.exists() or snapshot_tmp.exists() or manifest_tmp.exists()
                or snapshot_final.exists() or any(self.root.glob("snapshot-*.bin.tmp"))):
            raise SnapshotError("unfinished transaction or pre-existing snapshot artifact exists; preserve and review before installing")
        _write_fsynced(self.txn_path, txn_bytes)
        self._point("after_transaction_fsync")
        _fsync_dir(self.root)
        self._point("after_transaction_directory_fsync")
        _write_fsynced(snapshot_tmp, data)
        self._point("after_snapshot_file_fsync")
        # Hard-link publication is atomic and no-clobber: unlike os.replace(), it
        # cannot overwrite an existing immutable snapshot if one appears after
        # the preflight check. Unsupported filesystems fail closed.
        try:
            os.link(snapshot_tmp, snapshot_final)
        except FileExistsError as exc:
            raise SnapshotError("snapshot destination already exists; refusing to overwrite preserved artifact") from exc
        self._point("after_snapshot_replace")
        _fsync_dir(self.root)
        snapshot_tmp.unlink()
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
        # CURRENT.json is the sole commit point. Never delete a snapshot file
        # merely because an INSTALLING marker names it: that path may be retained
        # historical evidence. Ambiguous/incomplete candidates are quarantined.
        if not self.manifest_path.exists():
            raise SnapshotQuarantined("no committed manifest exists; manual trusted restore required")
        manifest, data = self._read_committed()
        if self.txn_path.exists():
            try:
                txn = json.loads(self.txn_path.read_bytes())
                if not isinstance(txn, dict) or set(txn) != {"sequence", "snapshot", "sha256"}:
                    raise ValueError("transaction marker schema mismatch")
                sequence = txn["sequence"]
                candidate = txn["snapshot"]
                digest = txn["sha256"]
                if type(sequence) is not int or sequence < 0:
                    raise ValueError("invalid transaction sequence")
                if (not isinstance(digest, str) or len(digest) != 64
                        or any(ch not in "0123456789abcdef" for ch in digest)):
                    raise ValueError("invalid transaction digest")
                expected_name = f"snapshot-{sequence}-{digest}.bin"
                if candidate != expected_name:
                    raise ValueError("transaction filename is not bound to its sequence and digest")
                expected = {"sequence": manifest["sequence"],
                            "snapshot": manifest["snapshot"],
                            "sha256": manifest["sha256"]}
                if txn == expected:
                    # Manifest and bytes are already independently verified. This is
                    # only cleanup of the transaction marker after a committed install.
                    self.txn_path.unlink()
                    _fsync_dir(self.root)
                else:
                    if sequence <= manifest["sequence"]:
                        raise ValueError("transaction candidate does not advance the committed sequence")
                    raise SnapshotQuarantined(
                        "uncommitted candidate preserved; marker and all snapshot/temp files retained for manual review"
                    )
            except SnapshotQuarantined:
                raise
            except Exception as exc:
                raise SnapshotQuarantined(
                    f"transaction marker is invalid; preserve marker and all snapshot evidence: {exc}"
                ) from exc
        # Deliberately do not unlink snapshot files, snapshot temp files or
        # CURRENT.json.tmp during recovery. Unowned/ambiguous files are evidence.
        return manifest, data
