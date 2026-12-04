"""Automatic full-backup snapshots: before imports and once a day.

Snapshots live in the normal backup directory so they can be restored from the
usual backup list. Only files named ``snapshot_*.zip`` are ever pruned.
"""

import time
from datetime import datetime
from pathlib import Path

from astrbot.core import logger
from astrbot.core.utils.astrbot_path import get_astrbot_backups_path

from .exporter import CMD_CONFIG_FILE_PATH, AstrBotExporter

# Newest snapshots to keep, besides one older than a week and one older than a month.
SNAPSHOT_KEEP = 5
DAY = 86400


async def take_snapshot(
    db,
    kb_manager,
    reason: str,
    backup_dir: str | None = None,
    config_path: str = CMD_CONFIG_FILE_PATH,
) -> str:
    """Save a full backup and prune older snapshots.

    Keeps the newest ``SNAPSHOT_KEEP`` snapshots plus the newest one older than
    a week and the newest one older than a month.

    Args:
        db: Main database to export.
        kb_manager: Knowledge base manager, or None to skip knowledge bases.
        reason: Short ASCII label written into the file name.
        backup_dir: Target directory; defaults to the AstrBot backup directory.
        config_path: Path of cmd_config.json to include.

    Returns:
        The snapshot file name inside the backup directory.
    """
    backup_dir = backup_dir or get_astrbot_backups_path()
    exporter = AstrBotExporter(
        main_db=db, kb_manager=kb_manager, config_path=config_path
    )
    path = Path(await exporter.export_all(output_dir=backup_dir))
    stamp = datetime.now().strftime("%Y%m%d_%H%M%S_%f")
    path = path.rename(path.with_name(f"snapshot_{reason}_{stamp}.zip"))
    snapshots = sorted(
        Path(backup_dir).glob("snapshot_*.zip"),
        key=lambda item: item.stat().st_mtime,
        reverse=True,
    )
    now = time.time()
    keep = set(snapshots[:SNAPSHOT_KEEP])
    for days in (7, 30):
        older = [item for item in snapshots if now - item.stat().st_mtime >= days * DAY]
        if older:
            keep.add(older[0])
    for item in snapshots:
        if item not in keep:
            item.unlink(missing_ok=True)
    logger.info(f"已保存快照 {path.name}")
    return path.name


def snapshot_age(backup_dir: str | None = None) -> float | None:
    """Return seconds since the newest snapshot, or None when there is none."""
    times = [
        item.stat().st_mtime
        for item in Path(backup_dir or get_astrbot_backups_path()).glob(
            "snapshot_*.zip"
        )
    ]
    return time.time() - max(times) if times else None
