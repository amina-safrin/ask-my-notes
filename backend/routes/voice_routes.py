"""FastAPI routes for the Gemini Live Voice Assistant."""

from fastapi import APIRouter, HTTPException, Query, Request, WebSocket

from services.gemini_live_service import get_voice_configuration, run_voice_session
from services.session_service import (
    SESSION_ID_COOKIE,
    resolve_session_id,
    validate_session_id,
)

router = APIRouter(tags=["voice"])


@router.get("/voice/status")
def voice_status(request: Request):
    """Return Gemini Live Voice Assistant readiness and active document info for this session."""
    session_id = resolve_session_id(request, create_if_missing=False)
    return get_voice_configuration(session_id=session_id)


@router.websocket("/ws/voice")
async def voice_websocket(
    websocket: WebSocket,
    session_id: str | None = Query(default=None),
    expected_doc_id: str | None = Query(default=None),
    expected_file: str | None = Query(default=None),
):
    """Bidirectional WebSocket endpoint bridging browser audio with Gemini Live API."""
    await websocket.accept()
    resolved_session_id: str | None = None
    try:
        raw_sid = (
            session_id
            or websocket.headers.get("X-Session-Id")
            or websocket.cookies.get(SESSION_ID_COOKIE)
        )
        resolved_session_id = validate_session_id(raw_sid)
    except HTTPException:
        resolved_session_id = None

    try:
        await run_voice_session(
            websocket,
            session_id=resolved_session_id,
            expected_doc_id=expected_doc_id,
            expected_file=expected_file,
        )
    finally:
        try:
            await websocket.close()
        except Exception:
            pass
