"""Automatic snapshots taken before imports, and how many are kept."""

import os
import time
from types import SimpleNamespace

import pytest

import astrbot.core.backup.snapshots as snapshot_module
from astrbot.core.backup.snapshots import SNAPSHOT_KEEP, snapshot_age
from astrbot.dashboard.services.backup_service import BackupService


@pytest.mark.asyncio
async def test_snapshot_keeps_newest_plus_one_week_and_one_month_old(
    tmp_path, monkeypatch
):
    class FakeExporter:
        def __init__(self, **_):
            pass

        async def export_all(self, output_dir=None, progress_callback=None):
            path = os.path.join(output_dir, "astrbot_backup_synthetic.zip")
            with open(path, "wb") as file:
                file.write(b"synthetic")
            return path

    monkeypatch.setattr(snapshot_module, "AstrBotExporter", FakeExporter)
    service = BackupService(None, SimpleNamespace(astrbot_config={}))
    service.backup_dir = str(tmp_path)
    service.data_dir = str(tmp_path)

    assert snapshot_age(str(tmp_path)) is None
    now = time.time()
    ages = {"recent": [1, 2, 3, 4, 5, 6], "week": [8, 9], "month": [31, 40]}
    for group, days in ages.items():
        for day in days:
            path = tmp_path / f"snapshot_{group}_{day}.zip"
            path.write_bytes(b"old")
            os.utime(path, (now - day * 86400, now - day * 86400))
    other = tmp_path / "manual_backup.zip"
    other.write_bytes(b"manual")
    os.utime(other, (now - 90 * 86400, now - 90 * 86400))

    name = await service.snapshot("memory-import")

    left = sorted(path.name for path in tmp_path.glob("snapshot_*.zip"))
    assert name.startswith("snapshot_memory-import_") and name in left
    assert len(left) == SNAPSHOT_KEEP + 2
    assert "snapshot_week_8.zip" in left and "snapshot_month_31.zip" in left
    assert "snapshot_week_9.zip" not in left and "snapshot_month_40.zip" not in left
    assert "snapshot_recent_6.zip" not in left
    # Backups the user made by hand are never pruned.
    assert other.exists()
    assert snapshot_age(str(tmp_path)) < 60
