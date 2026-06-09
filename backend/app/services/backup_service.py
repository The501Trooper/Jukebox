import os
import sqlite3
import tarfile
from datetime import datetime, timezone
from pathlib import Path


def _ensure_backup_dir(backup_path: str) -> Path:
    p = Path(backup_path)
    p.mkdir(parents=True, exist_ok=True)
    return p


def create_backup(db_path: str, covers_dir: str, backup_path: str) -> dict:
    """
    Hot-copy the SQLite DB using sqlite3.backup() (safe while the app is running),
    then tar the covers directory. Returns metadata for the created backup.
    """
    ts = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S")
    out_dir = _ensure_backup_dir(backup_path)

    db_filename = f"jukebox_{ts}.db"
    db_dest = out_dir / db_filename

    # Safe online backup — no risk of partial/corrupt copy
    src_conn = sqlite3.connect(db_path)
    dst_conn = sqlite3.connect(str(db_dest))
    try:
        src_conn.backup(dst_conn)
    finally:
        dst_conn.close()
        src_conn.close()

    # Tar the covers directory if it exists
    covers = Path(covers_dir)
    if covers.is_dir():
        covers_filename = f"covers_{ts}.tar.gz"
        with tarfile.open(out_dir / covers_filename, "w:gz") as tar:
            tar.add(covers, arcname=covers.name)

    stat = db_dest.stat()
    return {
        "filename": db_filename,
        "size_bytes": stat.st_size,
        "created_at": datetime.fromtimestamp(stat.st_mtime, tz=timezone.utc).isoformat(),
    }


def list_backups(backup_path: str) -> list[dict]:
    """Return all .db backup files, newest first."""
    out_dir = _ensure_backup_dir(backup_path)
    entries = []
    for f in out_dir.glob("*.db"):
        stat = f.stat()
        entries.append({
            "filename": f.name,
            "size_bytes": stat.st_size,
            "created_at": datetime.fromtimestamp(stat.st_mtime, tz=timezone.utc).isoformat(),
        })
    entries.sort(key=lambda e: e["created_at"], reverse=True)
    return entries


def restore_backup(filename: str, db_path: str, covers_dir: str, backup_path: str) -> None:
    """
    Restore a named backup file into the live database path.
    Also restores the matching covers tarball if it exists.
    Raises ValueError on path traversal or missing file.
    """
    # Reject any path components — filename must be a bare name
    if os.sep in filename or "/" in filename or "\\" in filename or ".." in filename:
        raise ValueError("Invalid filename")

    out_dir = _ensure_backup_dir(backup_path)
    src_db = out_dir / filename
    if not src_db.exists():
        raise FileNotFoundError(f"Backup not found: {filename}")

    # Restore database
    src_conn = sqlite3.connect(str(src_db))
    dst_conn = sqlite3.connect(db_path)
    try:
        src_conn.backup(dst_conn)
    finally:
        dst_conn.close()
        src_conn.close()

    # Restore covers if matching tarball exists
    ts_part = filename.removeprefix("jukebox_").removesuffix(".db")
    covers_tar = out_dir / f"covers_{ts_part}.tar.gz"
    if covers_tar.exists():
        covers = Path(covers_dir)
        parent = covers.parent
        parent.mkdir(parents=True, exist_ok=True)
        with tarfile.open(covers_tar, "r:gz") as tar:
            tar.extractall(parent)


def save_uploaded_backup(data: bytes, original_filename: str, backup_path: str) -> dict:
    """Save an uploaded .db file to the backup directory."""
    out_dir = _ensure_backup_dir(backup_path)

    # Sanitise filename: strip any path components, ensure .db extension
    safe_name = Path(original_filename).name
    if not safe_name.endswith(".db"):
        raise ValueError("Uploaded file must have a .db extension")

    dest = out_dir / safe_name
    # Avoid silently overwriting — append timestamp if name collides
    if dest.exists():
        ts = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S")
        safe_name = safe_name.removesuffix(".db") + f"_{ts}.db"
        dest = out_dir / safe_name

    dest.write_bytes(data)
    stat = dest.stat()
    return {
        "filename": safe_name,
        "size_bytes": stat.st_size,
        "created_at": datetime.fromtimestamp(stat.st_mtime, tz=timezone.utc).isoformat(),
    }
