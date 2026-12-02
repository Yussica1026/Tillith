"""Carry Tillith's own tables (personas' memories, worldbooks, life records…) in backups.

AstrBot's backup only knows its own models, so without this a restore would
silently drop everything Tillith adds on top.
"""

import importlib
from datetime import datetime

from sqlalchemy import DateTime, Table, delete, select
from sqlalchemy.dialects.sqlite import insert as sqlite_insert

from astrbot.core import logger

ARCHIVE_PATH = "databases/tillith_tables.json"
_MODULES = (
    "astrbot.dashboard.services.tillith_context",
    "astrbot.dashboard.services.tillith_favorites",
    "astrbot.dashboard.services.tillith_life",
    "astrbot.dashboard.services.tillith_messages",
    "astrbot.dashboard.services.tillith_session_service",
    "astrbot.dashboard.services.tillith_tool_audit",
)
# Embedding vectors are a cache and are rebuilt on demand.
_SKIPPED = {"tillith_memory_vectors"}


def tillith_tables() -> dict[str, Table]:
    tables: dict[str, Table] = {}
    for module_name in _MODULES:
        module = importlib.import_module(module_name)
        for value in vars(module).values():
            if (
                isinstance(value, Table)
                and value.name.startswith("tillith_")
                and value.name not in _SKIPPED
            ):
                tables[value.name] = value
    return tables


async def _create_missing(db, tables: dict[str, Table]) -> None:
    async with db.engine.begin() as conn:
        for table in tables.values():
            await conn.run_sync(table.create, checkfirst=True)


async def export_tables(db) -> dict[str, list[dict]]:
    tables = tillith_tables()
    await _create_missing(db, tables)
    data: dict[str, list[dict]] = {}
    async with db.engine.connect() as conn:
        for name, table in tables.items():
            rows = (await conn.execute(select(table))).mappings().all()
            data[name] = [dict(row) for row in rows]
    return data


def _restore_types(table: Table, row: dict) -> dict:
    values = {}
    for column in table.columns:
        if column.name not in row:
            continue
        value = row[column.name]
        if isinstance(column.type, DateTime) and isinstance(value, str):
            value = datetime.fromisoformat(value)
        values[column.name] = value
    return values


async def import_tables(db, data: dict, mode: str) -> dict[str, int]:
    """Restore rows; "replace" empties each restored table, "merge" keeps existing rows."""
    tables = tillith_tables()
    await _create_missing(db, tables)
    counts: dict[str, int] = {}
    async with db.engine.begin() as conn:
        for name, rows in data.items():
            table = tables.get(name)
            if table is None or not isinstance(rows, list):
                logger.warning(f"跳过未知的 Tillith 表: {name}")
                continue
            if mode == "replace":
                await conn.execute(delete(table))
            count = 0
            for row in rows:
                if not isinstance(row, dict):
                    continue
                values = _restore_types(table, row)
                if not values:
                    continue
                result = await conn.execute(
                    sqlite_insert(table).values(**values).on_conflict_do_nothing()
                )
                count += max(result.rowcount or 0, 0)
            counts[name] = count
    return counts
