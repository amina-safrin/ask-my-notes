# ingest.py - reads your PDFs, cuts them into small pieces
# and saves the pieces in the "notes box" (ChromaDB)
import hashlib
import os
import chromadb
from pypdf import PdfReader

# The notes box, saved in a folder called notes_db
CHROMA_DB_PATH = os.getenv("CHROMA_DB_PATH", "notes_db")
client = chromadb.PersistentClient(path=CHROMA_DB_PATH)
collection = client.get_or_create_collection("my_notes")


def clear_notes():
    """Remove all stored chunks from the legacy ChromaDB collection."""
    ids = collection.get()["ids"]
    if ids:
        collection.delete(ids=ids)


def get_active_file():
    """Return the source filename currently stored in legacy ChromaDB, if any."""
    if collection.count() == 0:
        return None
    result = collection.get(limit=1, include=["metadatas"])
    metadatas = result.get("metadatas") or []
    return metadatas[0].get("source") if metadatas else None


def cut_into_pieces(text, size=800, overlap=100):
    pieces = []
    start = 0
    while start < len(text):
        pieces.append(text[start:start + size])
        start = start + size - overlap
    return pieces


def add_pdf(path):
    name = os.path.basename(path)
    reader = PdfReader(path)
    count = 0
    for page_number, page in enumerate(reader.pages, start=1):
        text = page.extract_text() or ""
        for i, piece in enumerate(cut_into_pieces(text)):
            if piece.strip():
                collection.upsert(
                    ids=[f"{name}-page{page_number}-{i}"],
                    documents=[piece],
                    metadatas=[{"source": name, "page": page_number}],
                )
                count = count + 1
    print(f"Added {name}: {count} pieces")
    return count


# ---------- Session-scoped ChromaDB helpers ----------
def session_collection_name(session_id: str) -> str:
    """Derive a valid, collision-free ChromaDB collection name for a session."""
    digest = hashlib.sha256(session_id.encode("utf-8")).hexdigest()[:24]
    return f"sess_{digest}"


def get_session_collection(session_id: str):
    """Return (creating if needed) the isolated ChromaDB collection for a session."""
    return client.get_or_create_collection(session_collection_name(session_id))


def delete_session_collection(session_id: str) -> None:
    """Delete a session's ChromaDB collection completely."""
    name = session_collection_name(session_id)
    try:
        client.delete_collection(name=name)
    except Exception:
        pass


def add_session_pdf(session_id: str, doc_id: str, path: str, display_name: str | None = None) -> int:
    """Extract and store PDF chunks strictly inside the owning session's collection."""
    name = display_name or os.path.basename(path)
    col = get_session_collection(session_id)
    reader = PdfReader(path)
    count = 0
    for page_number, page in enumerate(reader.pages, start=1):
        text = page.extract_text() or ""
        for i, piece in enumerate(cut_into_pieces(text)):
            if piece.strip():
                col.upsert(
                    ids=[f"{doc_id}-page{page_number}-{i}"],
                    documents=[piece],
                    metadatas=[
                        {
                            "session_id": session_id,
                            "doc_id": doc_id,
                            "source": name,
                            "page": page_number,
                        }
                    ],
                )
                count += 1
    return count


def delete_session_doc_vectors(session_id: str, doc_id: str) -> None:
    """Delete all ChromaDB chunks belonging to a single document within a session."""
    col = get_session_collection(session_id)
    try:
        if col.count() > 0:
            col.delete(where={"doc_id": doc_id})
    except Exception:
        pass


def clear_session_vectors(session_id: str) -> None:
    """Remove all stored chunks from a single session's ChromaDB collection."""
    col = get_session_collection(session_id)
    try:
        ids = col.get()["ids"]
        if ids:
            col.delete(ids=ids)
    except Exception:
        pass


# This part runs only when you type: python ingest.py
if __name__ == "__main__":
    for file in os.listdir("docs"):
        if file.lower().endswith(".pdf"):
            add_pdf(os.path.join("docs", file))
    print("Total pieces in the notes box:", collection.count())
