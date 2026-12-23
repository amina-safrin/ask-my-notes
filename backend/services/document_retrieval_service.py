"""Document retrieval service scoped strictly to an anonymous user session."""

from ingest import get_session_collection
from services.session_service import (
    resolve_session_document,
    touch_session,
)


def get_active_document_state(session_id: str | None) -> dict:
    """Return the active PDF filename, doc_id, and chunk count for a single session."""
    if not session_id:
        return {
            "active_doc_id": None,
            "active_file": None,
            "pieces": 0,
            "ready": False,
        }

    doc = resolve_session_document(session_id)
    if not doc:
        return {
            "active_doc_id": None,
            "active_file": None,
            "pieces": 0,
            "ready": False,
        }

    count = int(doc.get("pieces") or 0)
    return {
        "active_doc_id": doc["doc_id"],
        "active_file": doc["filename"],
        "pieces": count,
        "ready": bool(doc["filename"] and count > 0),
    }


def _validate_document(
    session_id: str | None,
    expected_doc_id: str | None = None,
    expected_file: str | None = None,
) -> tuple[bool, str | None, str | None, int, str | None]:
    """Validate that the session has an active PDF matching expected doc_id/filename."""
    if not session_id:
        return False, None, None, 0, "No active workspace session. Please upload a PDF first."

    doc = resolve_session_document(session_id)
    if not doc or int(doc.get("pieces") or 0) <= 0:
        return False, None, None, 0, "No PDF is currently loaded. Please upload a PDF first."

    current_doc_id = doc["doc_id"]
    current_file = doc["filename"]
    count = int(doc.get("pieces") or 0)

    if expected_doc_id and current_doc_id != expected_doc_id:
        return (
            False,
            current_doc_id,
            current_file,
            count,
            f"The active PDF changed from '{expected_file or expected_doc_id}' to '{current_file}'. Please start a new voice session.",
        )

    if expected_file and not expected_doc_id and current_file != expected_file:
        return (
            False,
            current_doc_id,
            current_file,
            count,
            f"The active PDF changed from '{expected_file}' to '{current_file}'. Please start a new voice session.",
        )

    return True, current_doc_id, current_file, count, None


def retrieve_document_chunks(
    query: str,
    session_id: str | None = None,
    expected_doc_id: str | None = None,
    expected_file: str | None = None,
    n_results: int = 4,
) -> dict:
    """Query the session's ChromaDB collection strictly scoped to its active document."""
    ok, current_doc_id, current_file, count, err = _validate_document(
        session_id,
        expected_doc_id=expected_doc_id,
        expected_file=expected_file,
    )
    if not ok:
        changed = bool(
            (expected_doc_id and current_doc_id and current_doc_id != expected_doc_id)
            or (expected_file and current_file and current_file != expected_file)
        )
        return {
            "found": False,
            "document_changed": changed,
            "active_doc_id": current_doc_id,
            "active_file": current_file,
            "error": err,
            "chunks": [],
            "sources": [],
        }

    clean_query = (query or "").strip()
    if not clean_query:
        return get_document_overview(
            session_id=session_id,
            expected_doc_id=expected_doc_id,
            expected_file=expected_file,
            max_chunks=n_results,
        )

    touch_session(session_id)
    col = get_session_collection(session_id)
    results = col.query(
        query_texts=[clean_query],
        n_results=min(max(1, n_results), count),
        where={"doc_id": current_doc_id},
    )
    documents = (results.get("documents") or [[]])[0]
    metadatas = (results.get("metadatas") or [[]])[0]

    chunks = []
    sources = []
    seen_sources = set()
    for text, meta in zip(documents, metadatas):
        source = (meta or {}).get("source", current_file)
        page = (meta or {}).get("page", 1)
        chunks.append({"source": source, "page": page, "text": (text or "").strip()})
        key = (source, page)
        if key not in seen_sources:
            seen_sources.add(key)
            sources.append({"source": source, "page": page})

    return {
        "found": len(chunks) > 0,
        "document_changed": False,
        "active_doc_id": current_doc_id,
        "active_file": current_file,
        "chunks": chunks,
        "sources": sources,
    }


def get_document_overview(
    session_id: str | None = None,
    expected_doc_id: str | None = None,
    expected_file: str | None = None,
    max_chunks: int = 6,
) -> dict:
    """Fetch initial chunks of the session's active PDF for high-level summary questions."""
    ok, current_doc_id, current_file, count, err = _validate_document(
        session_id,
        expected_doc_id=expected_doc_id,
        expected_file=expected_file,
    )
    if not ok:
        changed = bool(
            (expected_doc_id and current_doc_id and current_doc_id != expected_doc_id)
            or (expected_file and current_file and current_file != expected_file)
        )
        return {
            "found": False,
            "document_changed": changed,
            "active_doc_id": current_doc_id,
            "active_file": current_file,
            "error": err,
            "chunks": [],
            "sources": [],
        }

    touch_session(session_id)
    col = get_session_collection(session_id)
    result = col.get(
        where={"doc_id": current_doc_id},
        limit=min(max(1, max_chunks), count),
        include=["documents", "metadatas"],
    )
    documents = result.get("documents") or []
    metadatas = result.get("metadatas") or []

    chunks = []
    sources = []
    seen_sources = set()
    for text, meta in zip(documents, metadatas):
        source = (meta or {}).get("source", current_file)
        page = (meta or {}).get("page", 1)
        chunks.append({"source": source, "page": page, "text": (text or "").strip()})
        key = (source, page)
        if key not in seen_sources:
            seen_sources.add(key)
            sources.append({"source": source, "page": page})

    return {
        "found": len(chunks) > 0,
        "document_changed": False,
        "active_doc_id": current_doc_id,
        "active_file": current_file,
        "chunks": chunks,
        "sources": sources,
    }
