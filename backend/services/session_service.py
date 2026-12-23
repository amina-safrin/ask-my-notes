"""Anonymous session management, isolated PDF storage, and TTL cleanup."""

from __future__ import annotations

import json
import os
import re
import shutil
import threading
import time
import uuid
from pathlib import Path

from fastapi import HTTPException, Request

from ingest import (
    add_session_pdf,
    clear_session_vectors,
    delete_session_collection,
    delete_session_doc_vectors,
)

SESSION_ID_COOKIE = "asknotes_session_id"
SESSION_ID_HEADER = "X-Session-Id"
SESSION_ID_PATTERN = re.compile(r"^[A-Za-z0-9_-]{16,64}$")

DEFAULT_TTL_SECONDS = int(os.getenv("SESSION_TTL_SECONDS", "86400"))
DEFAULT_CLEANUP_INTERVAL_SECONDS = int(os.getenv("SESSION_CLEANUP_INTERVAL_SECONDS", "900"))
MAX_CHAT_HISTORY = 200

_lock = threading.RLock()


def get_session_root() -> Path:
    """Return the root directory where per-session PDFs and workspaces live."""
    root = Path(os.getenv("SESSION_DOCS_DIR", "session_docs"))
    root.mkdir(parents=True, exist_ok=True)
    return root


def validate_session_id(raw_id: str | None) -> str | None:
    """Validate an incoming session ID against safe characters and length bounds."""
    if raw_id is None:
        return None
    cleaned = raw_id.strip()
    if not cleaned:
        return None
    if not SESSION_ID_PATTERN.fullmatch(cleaned):
        raise HTTPException(status_code=400, detail="Invalid session identifier.")
    return cleaned


def generate_session_id() -> str:
    """Generate a new opaque anonymous session identifier."""
    return uuid.uuid4().hex


def resolve_session_id(request: Request, *, create_if_missing: bool = False) -> str | None:
    """Extract session ID from header, query param, or cookie; optionally create one."""
    raw = (
        request.headers.get(SESSION_ID_HEADER)
        or request.query_params.get("session_id")
        or request.cookies.get(SESSION_ID_COOKIE)
    )
    sid = validate_session_id(raw)
    if sid is None and create_if_missing:
        sid = generate_session_id()
    return sid


def _session_dir(session_id: str) -> Path:
    validated = validate_session_id(session_id)
    if not validated:
        raise HTTPException(status_code=400, detail="Invalid session identifier.")
    root = get_session_root().resolve()
    target = (root / validated).resolve()
    if target.parent != root:
        raise HTTPException(status_code=400, detail="Invalid session path.")
    return target


def _workspace_path(session_id: str) -> Path:
    return _session_dir(session_id) / "workspace.json"


def _default_workspace(session_id: str) -> dict:
    now = time.time()
    return {
        "session_id": session_id,
        "created_at": now,
        "last_active_at": now,
        "active_doc_id": None,
        "documents": [],
        "chat_history": [],
    }


def _read_workspace(session_id: str, *, create_if_missing: bool = False) -> dict | None:
    with _lock:
        ws_file = _workspace_path(session_id)
        if not ws_file.exists():
            if not create_if_missing:
                return None
            ws = _default_workspace(session_id)
            _write_workspace(session_id, ws)
            return ws

        try:
            data = json.loads(ws_file.read_text(encoding="utf-8"))
        except Exception:
            if not create_if_missing:
                return None
            data = _default_workspace(session_id)

        data.setdefault("session_id", session_id)
        data.setdefault("created_at", time.time())
        data.setdefault("last_active_at", time.time())
        data.setdefault("active_doc_id", None)
        data.setdefault("documents", [])
        data.setdefault("chat_history", [])
        return data


def _write_workspace(session_id: str, data: dict) -> None:
    with _lock:
        sdir = _session_dir(session_id)
        sdir.mkdir(parents=True, exist_ok=True)
        data["last_active_at"] = time.time()
        ws_file = sdir / "workspace.json"
        tmp_file = sdir / "workspace.json.tmp"
        tmp_file.write_text(json.dumps(data), encoding="utf-8")
        tmp_file.replace(ws_file)


def touch_session(session_id: str) -> None:
    """Update last_active_at when an active session interacts with the workspace."""
    with _lock:
        ws = _read_workspace(session_id, create_if_missing=False)
        if ws is not None:
            _write_workspace(session_id, ws)


def _safe_pdf_filename(raw_name: str | None) -> str:
    base = os.path.basename((raw_name or "document.pdf").strip())
    # Strip control/path characters while preserving readable filenames
    cleaned = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", base).strip(" .")
    if not cleaned:
        cleaned = "document.pdf"
    if not cleaned.lower().endswith(".pdf"):
        cleaned = f"{cleaned}.pdf"
    return cleaned


def _format_documents(ws: dict) -> list[dict]:
    active_doc_id = ws.get("active_doc_id")
    docs = []
    for doc in ws.get("documents", []):
        docs.append(
            {
                "doc_id": doc["doc_id"],
                "filename": doc["filename"],
                "pieces": doc.get("pieces", 0),
                "uploaded_at": doc.get("uploaded_at"),
                "is_active": doc["doc_id"] == active_doc_id,
            }
        )
    return docs


def _active_doc_record(ws: dict) -> dict | None:
    active_doc_id = ws.get("active_doc_id")
    if not active_doc_id:
        return None
    for doc in ws.get("documents", []):
        if doc["doc_id"] == active_doc_id:
            return doc
    return None


def get_workspace_summary(session_id: str | None) -> dict:
    """Return workspace state strictly for the given session (empty for new sessions)."""
    if not session_id:
        return {
            "status": "running",
            "session_id": None,
            "pieces": 0,
            "active_file": None,
            "active_doc_id": None,
            "documents": [],
        }

    with _lock:
        ws = _read_workspace(session_id, create_if_missing=False)
        if ws is None:
            return {
                "status": "running",
                "session_id": session_id,
                "pieces": 0,
                "active_file": None,
                "active_doc_id": None,
                "documents": [],
            }

        touch_session(session_id)
        active = _active_doc_record(ws)
        return {
            "status": "running",
            "session_id": session_id,
            "pieces": active.get("pieces", 0) if active else 0,
            "active_file": active["filename"] if active else None,
            "active_doc_id": active["doc_id"] if active else None,
            "documents": _format_documents(ws),
        }


def list_session_documents(session_id: str | None) -> list[dict]:
    """List documents owned strictly by the specified session."""
    if not session_id:
        return []
    with _lock:
        ws = _read_workspace(session_id, create_if_missing=False)
        if ws is None:
            return []
        touch_session(session_id)
        return _format_documents(ws)


def resolve_session_document(session_id: str, doc_id: str | None = None) -> dict | None:
    """Return the requested document record (or active doc) strictly inside this session."""
    with _lock:
        ws = _read_workspace(session_id, create_if_missing=False)
        if ws is None:
            return None
        target_id = doc_id or ws.get("active_doc_id")
        if not target_id:
            return None
        for doc in ws.get("documents", []):
            if doc["doc_id"] == target_id:
                return dict(doc)
        return None


def save_uploaded_document(session_id: str, raw_filename: str | None, content: bytes) -> dict:
    """Store an uploaded PDF under a unique doc_id inside the session and index it."""
    safe_name = _safe_pdf_filename(raw_filename)
    doc_id = uuid.uuid4().hex[:12]
    stored_filename = f"{doc_id}_{safe_name}"

    with _lock:
        sdir = _session_dir(session_id)
        sdir.mkdir(parents=True, exist_ok=True)
        pdf_path = (sdir / stored_filename).resolve()
        if pdf_path.parent != sdir.resolve():
            raise HTTPException(status_code=400, detail="Invalid filename.")

        pdf_path.write_bytes(content)

    try:
        pieces = add_session_pdf(session_id, doc_id, str(pdf_path), display_name=safe_name)
    except Exception as exc:
        pdf_path.unlink(missing_ok=True)
        raise HTTPException(status_code=400, detail=f"Could not read PDF '{safe_name}': {exc}") from exc

    if pieces == 0:
        pdf_path.unlink(missing_ok=True)
        return {
            "session_id": session_id,
            "doc_id": None,
            "filename": safe_name,
            "pieces": 0,
            "message": f"No readable text was found in {safe_name}.",
            "documents": list_session_documents(session_id),
        }

    with _lock:
        ws = _read_workspace(session_id, create_if_missing=True)
        record = {
            "doc_id": doc_id,
            "filename": safe_name,
            "stored_filename": stored_filename,
            "pieces": pieces,
            "uploaded_at": time.time(),
        }
        ws["documents"].append(record)
        ws["active_doc_id"] = doc_id
        ws["chat_history"] = [
            {
                "id": f"{int(time.time() * 1000)}-upload-{doc_id}",
                "role": "bot",
                "isSystem": True,
                "pinned": False,
                "text": f"Loaded {safe_name} ({pieces} pieces). Ask me anything about {safe_name}!",
            }
        ]
        _write_workspace(session_id, ws)
        docs = _format_documents(ws)

    return {
        "session_id": session_id,
        "doc_id": doc_id,
        "filename": safe_name,
        "pieces": pieces,
        "message": f"Loaded {safe_name} ({pieces} pieces). Ask me anything about {safe_name}!",
        "documents": docs,
    }


def select_session_document(session_id: str, doc_id: str) -> dict:
    """Switch the active document within the caller's session."""
    with _lock:
        ws = _read_workspace(session_id, create_if_missing=False)
        if ws is None:
            raise HTTPException(status_code=404, detail="Document not found in this session.")

        target = next((d for d in ws.get("documents", []) if d["doc_id"] == doc_id), None)
        if not target:
            raise HTTPException(status_code=404, detail="Document not found in this session.")

        ws["active_doc_id"] = doc_id
        _write_workspace(session_id, ws)
        return get_workspace_summary(session_id)


def get_session_document_file(session_id: str, doc_id: str) -> tuple[Path, str]:
    """Return the PDF file path and filename if owned by this session; else 404."""
    with _lock:
        ws = _read_workspace(session_id, create_if_missing=False)
        if ws is None:
            raise HTTPException(status_code=404, detail="Document not found.")

        doc = next((d for d in ws.get("documents", []) if d["doc_id"] == doc_id), None)
        if not doc:
            raise HTTPException(status_code=404, detail="Document not found.")

        sdir = _session_dir(session_id).resolve()
        file_path = (sdir / doc["stored_filename"]).resolve()
        if file_path.parent != sdir or not file_path.is_file():
            raise HTTPException(status_code=404, detail="PDF file not found.")

        touch_session(session_id)
        return file_path, doc["filename"]


def delete_session_document(session_id: str, doc_id: str) -> dict:
    """Delete a single document (file + vectors) owned strictly by this session."""
    with _lock:
        ws = _read_workspace(session_id, create_if_missing=False)
        if ws is None:
            raise HTTPException(status_code=404, detail="Document not found.")

        docs = ws.get("documents", [])
        target = next((d for d in docs if d["doc_id"] == doc_id), None)
        if not target:
            raise HTTPException(status_code=404, detail="Document not found.")

        sdir = _session_dir(session_id).resolve()
        pdf_path = (sdir / target["stored_filename"]).resolve()
        if pdf_path.parent == sdir:
            pdf_path.unlink(missing_ok=True)

        ws["documents"] = [d for d in docs if d["doc_id"] != doc_id]
        if ws.get("active_doc_id") == doc_id:
            ws["active_doc_id"] = ws["documents"][-1]["doc_id"] if ws["documents"] else None
            if not ws["documents"]:
                ws["chat_history"] = []

        _write_workspace(session_id, ws)

    delete_session_doc_vectors(session_id, doc_id)
    return get_workspace_summary(session_id)


def clear_session_workspace(session_id: str | None) -> dict:
    """Remove all uploaded PDFs, vector chunks, and chat history for one session only."""
    if not session_id:
        return get_workspace_summary(None)

    with _lock:
        ws = _read_workspace(session_id, create_if_missing=False)
        if ws is not None:
            sdir = _session_dir(session_id).resolve()
            for doc in ws.get("documents", []):
                pdf_path = (sdir / doc["stored_filename"]).resolve()
                if pdf_path.parent == sdir:
                    pdf_path.unlink(missing_ok=True)
            ws["documents"] = []
            ws["active_doc_id"] = None
            ws["chat_history"] = []
            _write_workspace(session_id, ws)

    clear_session_vectors(session_id)
    return get_workspace_summary(session_id)


def get_chat_history(session_id: str | None) -> list[dict]:
    """Return persisted chat messages for this session."""
    if not session_id:
        return []
    with _lock:
        ws = _read_workspace(session_id, create_if_missing=False)
        if ws is None:
            return []
        touch_session(session_id)
        return list(ws.get("chat_history", []))


def append_chat_messages(session_id: str, messages: list[dict]) -> list[dict]:
    """Append chat turns to this session's history, bounded to MAX_CHAT_HISTORY."""
    with _lock:
        ws = _read_workspace(session_id, create_if_missing=True)
        history = list(ws.get("chat_history", []))
        history.extend(messages)
        ws["chat_history"] = history[-MAX_CHAT_HISTORY:]
        _write_workspace(session_id, ws)
        return ws["chat_history"]


def replace_chat_history(session_id: str, messages: list[dict]) -> list[dict]:
    """Replace this session's chat history (e.g., Clear Chat or Pin toggle sync)."""
    with _lock:
        ws = _read_workspace(session_id, create_if_missing=True)
        ws["chat_history"] = list(messages)[-MAX_CHAT_HISTORY:]
        _write_workspace(session_id, ws)
        return ws["chat_history"]


def cleanup_expired_sessions(ttl_seconds: int | None = None) -> list[str]:
    """Remove abandoned sessions older than TTL along with their PDFs and vectors."""
    effective_ttl = DEFAULT_TTL_SECONDS if ttl_seconds is None else ttl_seconds
    now = time.time()
    removed: list[str] = []
    root = get_session_root().resolve()

    with _lock:
        for entry in list(root.iterdir()):
            if not entry.is_dir():
                continue
            sid = entry.name
            if not SESSION_ID_PATTERN.fullmatch(sid):
                continue

            ws_file = entry / "workspace.json"
            last_active = None
            if ws_file.is_file():
                try:
                    data = json.loads(ws_file.read_text(encoding="utf-8"))
                    last_active = float(data.get("last_active_at", 0))
                except Exception:
                    last_active = None
            if last_active is None:
                try:
                    last_active = entry.stat().st_mtime
                except Exception:
                    last_active = 0.0

            if (now - last_active) >= effective_ttl:
                delete_session_collection(sid)
                shutil.rmtree(entry, ignore_errors=True)
                removed.append(sid)

    return removed
