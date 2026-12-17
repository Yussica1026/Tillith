"""Backups keep Tillith's own tables and can merge another instance's data in."""

import json
import zipfile

import pytest
import pytest_asyncio

from astrbot.core.backup.importer import AstrBotImporter
from astrbot.core.backup.tillith_tables import (
    ARCHIVE_PATH,
    export_tables,
    import_tables,
)
from astrbot.core.config.default import VERSION
from astrbot.core.db.sqlite import SQLiteDatabase
from astrbot.dashboard.services.tillith_context import get_context_service


@pytest_asyncio.fixture
async def db(tmp_path):
    database = SQLiteDatabase(str(tmp_path / "main.db"))
    await database.initialize()
    database.inited = True
    await database.insert_persona("kept", "Existing persona")
    yield database
    await database.engine.dispose()


@pytest.mark.asyncio
async def test_tillith_tables_round_trip_without_vector_cache(db, tmp_path):
    service = get_context_service(db)
    memory = await service.save_memory("owner", {"persona_id": "kept", "text": "rain"})
    data = await export_tables(db)
    assert [row["id"] for row in data["tillith_memories"]] == [memory["id"]]
    assert "tillith_memory_vectors" not in data

    target = SQLiteDatabase(str(tmp_path / "target.db"))
    await target.initialize()
    try:
        counts = await import_tables(
            target, json.loads(json.dumps(data, default=str)), "merge"
        )
        assert counts["tillith_memories"] == 1
        again = await import_tables(
            target, json.loads(json.dumps(data, default=str)), "merge"
        )
        assert again["tillith_memories"] == 0  # merge never duplicates
        rows = await get_context_service(target).list_memories("owner", "kept")
        assert [row["text"] for row in rows] == ["rain"]
    finally:
        await target.engine.dispose()


def write_backup(path, main_db, *, version=VERSION, config=None, files=None):
    manifest = {"version": "1.1", "astrbot_version": version, "directories": []}
    with zipfile.ZipFile(path, "w") as zf:
        zf.writestr("databases/main_db.json", json.dumps(main_db))
        if config is not None:
            zf.writestr("config/cmd_config.json", json.dumps(config))
        for name, content in (files or {}).items():
            manifest["directories"] = ["plugins"]
            zf.writestr(f"directories/plugins/{name}", content)
        zf.writestr("manifest.json", json.dumps(manifest))


@pytest.mark.asyncio
async def test_merge_import_keeps_existing_and_adds_older_backup(
    db, tmp_path, monkeypatch
):
    plugins = tmp_path / "plugins"
    (plugins / "mine").mkdir(parents=True)
    (plugins / "mine" / "main.py").write_text("existing")
    monkeypatch.setattr(
        "astrbot.core.backup.importer.get_backup_directories",
        lambda: {"plugins": str(plugins)},
    )
    config_path = tmp_path / "cmd_config.json"
    config_path.write_text(
        json.dumps({"provider": [{"id": "mine", "model": "a"}], "platform": []})
    )
    backup = tmp_path / "older.zip"
    write_backup(
        backup,
        {
            "personas": [
                {"id": 1, "persona_id": "kept", "system_prompt": "From backup"},
                {"id": 1, "persona_id": "added", "system_prompt": "Imported persona"},
            ]
        },
        version="4.23.0",
        config={
            "provider": [{"id": "mine", "model": "b"}, {"id": "dad", "model": "c"}],
            "platform": [{"id": "qq"}],
        },
        files={"mine/main.py": "from backup", "theirs/main.py": "new plugin"},
    )

    importer = AstrBotImporter(main_db=db, config_path=str(config_path))
    result = await importer.import_all(str(backup), mode="merge")

    assert result.success, result.errors
    assert (await db.get_persona_by_id("kept")).system_prompt == "Existing persona"
    assert (await db.get_persona_by_id("added")).system_prompt == "Imported persona"
    config = json.loads(config_path.read_text())
    assert [p["id"] for p in config["provider"]] == ["mine", "dad"]
    assert config["provider"][0]["model"] == "a"
    assert [p["id"] for p in config["platform"]] == ["qq"]
    assert (plugins / "mine" / "main.py").read_text() == "existing"
    assert (plugins / "theirs" / "main.py").read_text() == "new plugin"


def test_version_rule_accepts_older_backups_only(db):
    importer = AstrBotImporter(main_db=db)
    assert importer._check_version_compatibility("4.23.0")["can_import"] is True
    assert importer._check_version_compatibility("4.999.0")["can_import"] is False
    assert importer._check_version_compatibility("3.5.0")["can_import"] is False


@pytest.mark.asyncio
async def test_unknown_import_mode_is_refused(db, tmp_path):
    backup = tmp_path / "any.zip"
    write_backup(backup, {})
    result = await AstrBotImporter(main_db=db).import_all(str(backup), mode="mix")
    assert not result.success
    assert ARCHIVE_PATH.startswith("databases/")


@pytest.mark.asyncio
async def test_data_only_import_leaves_keys_settings_and_plugins(
    db, tmp_path, monkeypatch
):
    plugins = tmp_path / "plugins"
    monkeypatch.setattr(
        "astrbot.core.backup.importer.get_backup_directories",
        lambda: {"plugins": str(plugins)},
    )
    config_path = tmp_path / "cmd_config.json"
    config_path.write_text(json.dumps({"provider": [], "platform": []}))
    backup = tmp_path / "dad.zip"
    write_backup(
        backup,
        {
            "personas": [{"id": 1, "persona_id": "dad", "system_prompt": "Hi"}],
            "platform_message_history": [
                {
                    "id": 1,
                    "platform_id": "qq",
                    "user_id": "u",
                    "content": {"text": "hi"},
                    "created_at": "2026-01-01T00:00:00+00:00",
                },
                {
                    "id": 2,
                    "platform_id": "qq",
                    "user_id": "u",
                    "content": {"text": "hello"},
                    "created_at": "2026-01-01T00:00:05+00:00",
                },
            ],
            "api_keys": [{"id": 1, "name": "theirs"}],
            "cron_jobs": [{"id": 1}],
        },
        config={"provider": [{"id": "dad", "key": "secret"}], "platform": []},
        files={"theirs/main.py": "plugin"},
    )
    importer = AstrBotImporter(main_db=db, config_path=str(config_path))

    preview = importer.pre_check(str(backup)).backup_summary["preview"]
    assert preview["personas"] == ["dad"]
    assert preview["messages"] == {"qq": 2}
    assert preview["api_keys"] == 1

    refused = await importer.import_all(str(backup), mode="replace", content="data")
    assert not refused.success
    result = await importer.import_all(str(backup), mode="merge", content="data")

    assert result.success, result.errors
    assert (await db.get_persona_by_id("dad")).system_prompt == "Hi"
    assert result.imported_tables["platform_message_history"] == 2
    assert "api_keys" not in result.imported_tables
    assert "cron_jobs" not in result.imported_tables
    assert json.loads(config_path.read_text())["provider"] == []
    assert not (plugins / "theirs").exists()

    again = await importer.import_all(str(backup), mode="merge", content="data")
    assert again.success, again.errors
    assert again.imported_tables["platform_message_history"] == 0
