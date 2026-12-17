"""Authenticated mobile life entries."""

from fastapi import APIRouter, Depends, Request

from astrbot.dashboard.responses import ApiError, ok
from astrbot.dashboard.services.tillith_context import get_context_service
from astrbot.dashboard.services.tillith_life import (
    EntryPatch,
    EntryWrite,
    get_life_service,
)

from .auth import AuthContext, ScopeDependency

router = APIRouter(tags=["Tillith Life"])
require_chat = ScopeDependency("chat")


@router.get("/tillith/life/{persona_id:path}/entries")
async def list_entries(
    persona_id: str, request: Request, auth: AuthContext = Depends(require_chat)
):
    return ok(
        {
            "items": await get_life_service(request.app.state.db).list_entries(
                auth.username, persona_id
            )
        }
    )


@router.post("/tillith/life/{persona_id:path}/entries")
async def create_entry(
    persona_id: str,
    payload: EntryWrite,
    request: Request,
    auth: AuthContext = Depends(require_chat),
):
    return ok(
        await get_life_service(request.app.state.db).create(
            auth.username, persona_id, payload
        )
    )


@router.patch("/tillith/life/{persona_id:path}/entries/{entry_id}")
async def update_entry(
    persona_id: str,
    entry_id: str,
    payload: EntryPatch,
    request: Request,
    auth: AuthContext = Depends(require_chat),
):
    return ok(
        await get_life_service(request.app.state.db).change(
            auth.username, persona_id, entry_id, payload
        )
    )


@router.delete("/tillith/life/{persona_id:path}/entries/{entry_id}")
async def delete_entry(
    persona_id: str,
    entry_id: str,
    request: Request,
    auth: AuthContext = Depends(require_chat),
):
    return ok(
        await get_life_service(request.app.state.db).change(
            auth.username, persona_id, entry_id, None
        )
    )


@router.post("/tillith/life/{persona_id:path}/dream")
async def dream(
    persona_id: str, request: Request, auth: AuthContext = Depends(require_chat)
):
    # Dream with the persona's default model when set, else the core default.
    settings = await get_context_service(request.app.state.db).persona_preferences(
        auth.username, persona_id
    )
    manager = request.app.state.core_lifecycle.provider_manager
    provider = None
    if settings.get("default_provider_id"):
        provider = await manager.get_provider_by_id(settings["default_provider_id"])
    provider = (
        provider
        or manager.curr_provider_inst
        or next(iter(manager.provider_insts), None)
    )
    if provider is None or not hasattr(provider, "text_chat"):
        raise ApiError("No chat model is configured", 409)

    async def generate(system_prompt, prompt):
        return (
            await provider.text_chat(prompt=prompt, system_prompt=system_prompt)
        ).completion_text

    return ok(
        await get_life_service(request.app.state.db).dream(
            auth.username, persona_id, generate
        )
    )
