from datetime import datetime
from typing import Literal, Optional

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from app.core.environment import (
    EnvironmentStatus,
    WriteToggleForbiddenError,
    firefly_write_guard,
)

router = APIRouter(prefix="/environment", tags=["Environment"])


class EnvironmentStatusResponse(BaseModel):
    app_env: Literal["prod", "dev"]
    firefly_writes_enabled: bool
    firefly_writes_expires_at: Optional[datetime] = None
    auto_relock_minutes: int


class FireflyWritesToggleRequest(BaseModel):
    enabled: bool


def _to_response(status: EnvironmentStatus) -> EnvironmentStatusResponse:
    return EnvironmentStatusResponse(
        app_env=status.app_env,
        firefly_writes_enabled=status.firefly_writes_enabled,
        firefly_writes_expires_at=status.firefly_writes_expires_at,
        auto_relock_minutes=status.auto_relock_minutes,
    )


@router.get("", response_model=EnvironmentStatusResponse)
async def get_environment_status() -> EnvironmentStatusResponse:
    """Return runtime environment and Firefly write-gate status without calling Firefly."""
    return _to_response(firefly_write_guard.get_status())


@router.put("/firefly-writes", response_model=EnvironmentStatusResponse)
async def toggle_firefly_writes(
    payload: FireflyWritesToggleRequest,
) -> EnvironmentStatusResponse:
    """Enable or lock Firefly III writes in memory when APP_ENV=dev."""
    try:
        status = firefly_write_guard.set_writes_enabled(payload.enabled)
    except WriteToggleForbiddenError as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc
    return _to_response(status)
