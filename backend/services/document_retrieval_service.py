"""Document retrieval service reusing Ask My Notes' existing ChromaDB collection."""

from ingest import collection, get_active_file


def get_active_document_state() -> dict:
    """Return the currently loaded PDF filename and chunk count."""
    count = collection.count()
    active_file = get_active_file() if count > 0 else None
    return {
        "active_file": active_file,
        "pieces": count,
        "ready": bool(active_file and count > 0),
    }


def _validate_document(expected_file: str | None = None) -> tuple[bool, str | None, int, str | None]:
    """Validate that a PDF is loaded and matches the expected session document."""
    count = collection.count()
    current_file = get_active_file() if count > 0 else None

    if count == 0 or not current_file:
        return False, None, 0, "No PDF is currently loaded. Please upload a PDF first."

    if expected_file and current_file != expected_file:
        return (
            False,
            current_file,
            count,
            f"The active PDF changed from '{expected_file}' to '{current_file}'. Please start a new voice session.",
        )

    return True, current_file, count, None


def retrieve_document_chunks(
    query: str,
    expected_file: str | None = None,
    n_results: int = 4,
) -> dict:
    """Query ChromaDB for relevant chunks scoped strictly to the active PDF."""
    ok, current_file, count, err = _validate_document(expected_file)
    if not ok:
        return {
            "found": False,
            "document_changed": bool(expected_file and current_file and current_file != expected_file),
            "active_file": current_file,
            "error": err,
            "chunks": [],
            "sources": [],
        }

    clean_query = (query or "").strip()
    if not clean_query:
        return get_document_overview(expected_file=expected_file, max_chunks=n_results)

    results = collection.query(
        query_texts=[clean_query],
        n_results=min(max(1, n_results), count),
        where={"source": current_file},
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
        "active_file": current_file,
        "chunks": chunks,
        "sources": sources,
    }


def get_document_overview(
    expected_file: str | None = None,
    max_chunks: int = 6,
) -> dict:
    """Fetch initial chunks of the active PDF for high-level summary or topic questions."""
    ok, current_file, count, err = _validate_document(expected_file)
    if not ok:
        return {
            "found": False,
            "document_changed": bool(expected_file and current_file and current_file != expected_file),
            "active_file": current_file,
            "error": err,
            "chunks": [],
            "sources": [],
        }

    result = collection.get(
        where={"source": current_file},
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
        "active_file": current_file,
        "chunks": chunks,
        "sources": sources,
    }
