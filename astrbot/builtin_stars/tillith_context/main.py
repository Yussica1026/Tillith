"""Inject explicitly enabled personal context using the standard request hook."""

import asyncio
import json

from sqlalchemy import select

from astrbot.api import logger, star
from astrbot.api.event import AstrMessageEvent, filter
from astrbot.api.provider import ProviderRequest
from astrbot.core.provider.provider import EmbeddingProvider
from astrbot.core.backup.snapshots import DAY, snapshot_age, take_snapshot
from astrbot.core.db.po import PlatformMessageHistory
from astrbot.core.platform.sources.webchat.webchat_queue_mgr import webchat_queue_mgr
from astrbot.dashboard.responses import ApiError
from astrbot.dashboard.services.tillith_context import (
    CONSOLIDATE_EVERY,
    get_context_service,
)

TOOLS = ("memory_search", "memory_create", "memory_update")


class Main(star.Star):
    """Use authenticated webchat session ownership for every hook and tool call."""

    def __init__(self, context: star.Context):
        super().__init__(context)
        self.service = get_context_service(context.get_db())
        self.snapshot_task = None
        self.consolidating = set()

    async def initialize(self):
        async def daily_snapshots():
            # Check hourly; snapshot when the newest one is a day old or missing.
            while True:
                try:
                    age = snapshot_age()
                    if age is None or age >= DAY:
                        await take_snapshot(
                            self.context.get_db(), self.context.kb_manager, "daily"
                        )
                except Exception as exc:
                    logger.warning(f"每日快照失败: {exc}")
                await asyncio.sleep(3600)

        self.snapshot_task = asyncio.create_task(daily_snapshots())

    async def terminate(self):
        if self.snapshot_task:
            self.snapshot_task.cancel()

    async def identity(self, event):
        """Resolve only a genuine owned webchat session, never model-provided identity."""
        if event.get_platform_name() != "webchat" or not event.session_id.startswith(
            "webchat!"
        ):
            raise ApiError(
                "Personal context is only available in owned webchat sessions"
            )
        owner = event.get_sender_id()
        session_id = event.session_id.rsplit("!", 1)[-1]
        binding = await self.service.context(owner, session_id)
        return owner, session_id, binding

    async def embedder(self, owner, persona_id):
        """The embedding provider the owner chose for this persona's memory recall."""
        if not persona_id:
            return None
        try:
            preferences = await self.service.persona_preferences(owner, persona_id)
        except ApiError:
            return None
        provider_id = preferences.get("memory_embedding_provider_id")
        provider = self.context.get_provider_by_id(provider_id) if provider_id else None
        return provider if isinstance(provider, EmbeddingProvider) else None

    @filter.after_message_sent()
    async def auto_consolidate(self, event: AstrMessageEvent):
        """Tidy new messages into memories in the background when the persona opted in."""
        try:
            owner, session_id, binding = await self.identity(event)
        except ApiError:
            return
        persona_id = binding["persona_id"]
        if not persona_id or not binding["memory_enabled"]:
            return
        if (owner, session_id) in self.consolidating:
            return
        try:
            settings = await self.service.persona_preferences(owner, persona_id)
        except ApiError:
            return
        provider = self.context.get_using_provider(event.unified_msg_origin)
        if not settings.get("memory_auto_consolidate") or provider is None:
            return

        async def generate(prompt):
            return (await provider.text_chat(prompt=prompt)).completion_text

        async def run():
            try:
                await self.service.consolidate(
                    owner, session_id, generate, minimum=CONSOLIDATE_EVERY
                )
            except Exception as exc:
                logger.warning(f"自动整理记忆失败: {exc}")
            finally:
                self.consolidating.discard((owner, session_id))

        self.consolidating.add((owner, session_id))
        asyncio.create_task(run())

    @filter.on_llm_request()
    async def inject_context(self, event: AstrMessageEvent, req: ProviderRequest):
        """Decorate the actual request and publish the exact per-checkpoint sources."""
        session_id = None
        try:
            owner, session_id, binding = await self.identity(event)
        except ApiError:
            binding = {"memory_tools_enabled": False}
        if req.func_tool and not binding["memory_tools_enabled"]:
            for name in TOOLS:
                req.func_tool.remove_tool(name)
        checkpoint_id = event.get_extra("llm_checkpoint_id")
        if not checkpoint_id or session_id is None:
            return
        run_id = str(event.message_obj.message_id)
        evidence = await self.service.inject(
            owner,
            session_id,
            run_id,
            checkpoint_id,
            req,
            await self.embedder(owner, binding["persona_id"])
            if binding["memory_enabled"]
            else None,
        )
        await webchat_queue_mgr.put_back_queue(
            run_id,
            {
                "type": "context_sources",
                "data": evidence,
                "message_id": run_id,
                "streaming": True,
            },
        )

    @filter.llm_tool(name="memory_search")
    async def memory_search(self, event: AstrMessageEvent, query: str):
        """Search enabled memories for this session's persona by meaning and wording.

        Args:
            query(string): What to look for in this persona's memories.
        """
        owner, session_id, binding = await self.identity(event)
        if not binding["memory_tools_enabled"] or not binding["persona_id"]:
            return "Memory tools are not enabled for this persona session"
        rows = await self.service.recall(
            owner,
            binding["persona_id"],
            query[:500],
            await self.embedder(owner, binding["persona_id"]),
            limit=10,
        )
        return json.dumps(rows, ensure_ascii=False)

    @filter.llm_tool(name="memory_create")
    async def memory_create(self, event: AstrMessageEvent, text: str):
        """Save a memory only when the user enabled memory tools for this persona.

        Args:
            text(string): The concise fact or preference to remember.
        """
        owner, session_id, binding = await self.identity(event)
        if not binding["memory_tools_enabled"] or not binding["persona_id"]:
            return "Memory tools are not enabled for this persona session"
        if not text.strip() or len(text) > 8000:
            return "Memory text must contain 1–8000 characters"
        async with self.service.db.engine.connect() as conn:
            source_id = (
                await conn.execute(
                    select(PlatformMessageHistory.id)
                    .where(
                        PlatformMessageHistory.platform_id == "webchat",
                        PlatformMessageHistory.user_id == session_id,
                        PlatformMessageHistory.llm_checkpoint_id
                        == event.get_extra("llm_checkpoint_id"),
                        PlatformMessageHistory.content["type"].as_string() == "user",
                    )
                    .order_by(PlatformMessageHistory.id.desc())
                    .limit(1)
                )
            ).scalar_one_or_none()
        return json.dumps(
            await self.service.save_memory(
                owner,
                {
                    "persona_id": binding["persona_id"],
                    "text": text,
                    "source_message_id": source_id,
                },
            ),
            ensure_ascii=False,
        )

    @filter.llm_tool(name="memory_update")
    async def memory_update(self, event: AstrMessageEvent, memory_id: str, text: str):
        """Update an existing memory in this session's enabled persona scope.

        Args:
            memory_id(string): Identifier returned by memory search.
            text(string): Replacement memory text.
        """
        owner, _, binding = await self.identity(event)
        if not binding["memory_tools_enabled"] or not binding["persona_id"]:
            return "Memory tools are not enabled for this persona session"
        rows = await self.service.list_memories(owner, binding["persona_id"])
        if not any(row["id"] == memory_id for row in rows):
            return "Memory not found for this persona"
        if not text.strip() or len(text) > 8000:
            return "Memory text must contain 1–8000 characters"
        return json.dumps(
            await self.service.save_memory(owner, {"text": text}, memory_id),
            ensure_ascii=False,
        )
