"""FastAPI routes for the Gemini Live Voice Assistant."""

from fastapi import APIRouter, Query, WebSocket

from services.gemini_live_service import get_voice_configuration, run_voice_session

router = APIRouter(tags=["voice"])


@router.get("/voice/status")
def voice_status():
    """Return Gemini Live Voice Assistant readiness and active document info."""
    return get_voice_configuration()


@router.websocket("/ws/voice")
async def voice_websocket(
    websocket: WebSocket,
    expected_file: str | None = Query(default=None),
):
    """Bidirectional WebSocket endpoint bridging browser audio with Gemini Live API."""
    await websocket.accept()
    try:
        await run_voice_session(websocket, expected_file=expected_file)
    finally:
        try:
            await websocket.close()
        except Exception:
            pass
