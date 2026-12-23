# main.py - FastAPI backend with isolated anonymous browser workspaces
import asyncio
from contextlib import asynccontextmanager
from datetime import datetime
import os
import time

from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException, Request, Response, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from groq import Groq
from pydantic import BaseModel

from routes.voice_routes import router as voice_router
from services.document_retrieval_service import retrieve_document_chunks
from services.session_service import (
    DEFAULT_CLEANUP_INTERVAL_SECONDS,
    SESSION_ID_COOKIE,
    SESSION_ID_HEADER,
    append_chat_messages,
    cleanup_expired_sessions,
    clear_session_workspace,
    delete_session_document,
    get_chat_history,
    get_session_document_file,
    get_workspace_summary,
    list_session_documents,
    replace_chat_history,
    resolve_session_document,
    resolve_session_id,
    save_uploaded_document,
    select_session_document,
)

load_dotenv()  # read the .env file
ai = Groq(api_key=os.getenv("GROQ_API_KEY"))


@asynccontextmanager
async def lifespan(_app: FastAPI):
    cleanup_expired_sessions()
    stop_event = asyncio.Event()

    async def periodic_cleanup() -> None:
        while not stop_event.is_set():
            try:
                await asyncio.wait_for(
                    stop_event.wait(),
                    timeout=max(60, DEFAULT_CLEANUP_INTERVAL_SECONDS),
                )
            except asyncio.TimeoutError:
                cleanup_expired_sessions()

    cleanup_task = asyncio.create_task(periodic_cleanup())
    try:
        yield
    finally:
        stop_event.set()
        cleanup_task.cancel()
        try:
            await cleanup_task
        except asyncio.CancelledError:
            pass


app = FastAPI(lifespan=lifespan)

# Allow our React page to talk to this backend
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=[SESSION_ID_HEADER],
)


class Question(BaseModel):
    question: str
    doc_id: str | None = None


class ChatHistoryPayload(BaseModel):
    messages: list[dict]


def _attach_session_metadata(response: Response, session_id: str) -> None:
    response.headers[SESSION_ID_HEADER] = session_id
    response.set_cookie(
        key=SESSION_ID_COOKIE,
        value=session_id,
        httponly=True,
        samesite="lax",
    )


def _format_time_label() -> str:
    return datetime.now().strftime("%I:%M %p").lstrip("0")


@app.get("/")
def home(request: Request, response: Response):
    session_id = resolve_session_id(request, create_if_missing=False)
    if session_id:
        _attach_session_metadata(response, session_id)
    return get_workspace_summary(session_id)


@app.get("/documents")
def list_documents(request: Request, response: Response):
    session_id = resolve_session_id(request, create_if_missing=False)
    if session_id:
        _attach_session_metadata(response, session_id)
    return {
        "session_id": session_id,
        "documents": list_session_documents(session_id),
    }


@app.post("/upload")
def upload(request: Request, response: Response, file: UploadFile):
    session_id = resolve_session_id(request, create_if_missing=True)
    assert session_id is not None
    _attach_session_metadata(response, session_id)

    raw_bytes = file.file.read()
    result = save_uploaded_document(session_id, file.filename, raw_bytes)
    return result


@app.post("/documents/{doc_id}/select")
def select_document(doc_id: str, request: Request, response: Response):
    session_id = resolve_session_id(request, create_if_missing=False)
    if not session_id:
        raise HTTPException(status_code=404, detail="Document not found in this session.")
    _attach_session_metadata(response, session_id)
    return select_session_document(session_id, doc_id)


@app.get("/documents/{doc_id}/preview")
def preview_document(doc_id: str, request: Request):
    session_id = resolve_session_id(request, create_if_missing=False)
    if not session_id:
        raise HTTPException(status_code=404, detail="Document not found.")
    file_path, filename = get_session_document_file(session_id, doc_id)
    return FileResponse(
        path=str(file_path),
        media_type="application/pdf",
        headers={"Content-Disposition": f'inline; filename="{filename}"'},
    )


@app.delete("/documents/{doc_id}")
def delete_document(doc_id: str, request: Request, response: Response):
    session_id = resolve_session_id(request, create_if_missing=False)
    if not session_id:
        raise HTTPException(status_code=404, detail="Document not found.")
    _attach_session_metadata(response, session_id)
    return delete_session_document(session_id, doc_id)


@app.post("/clear")
def clear_workspace(request: Request, response: Response):
    session_id = resolve_session_id(request, create_if_missing=False)
    if session_id:
        _attach_session_metadata(response, session_id)
    return clear_session_workspace(session_id)


@app.get("/chat/history")
def read_chat_history(request: Request, response: Response):
    session_id = resolve_session_id(request, create_if_missing=False)
    if session_id:
        _attach_session_metadata(response, session_id)
    return {"session_id": session_id, "messages": get_chat_history(session_id)}


@app.put("/chat/history")
def sync_chat_history(payload: ChatHistoryPayload, request: Request, response: Response):
    session_id = resolve_session_id(request, create_if_missing=True)
    assert session_id is not None
    _attach_session_metadata(response, session_id)
    saved = replace_chat_history(session_id, payload.messages)
    return {"session_id": session_id, "messages": saved}


@app.delete("/chat/history")
def wipe_chat_history(request: Request, response: Response):
    session_id = resolve_session_id(request, create_if_missing=False)
    if not session_id:
        return {"session_id": None, "messages": []}
    _attach_session_metadata(response, session_id)
    saved = replace_chat_history(session_id, [])
    return {"session_id": session_id, "messages": saved}


@app.post("/ask")
def ask(q: Question, request: Request, response: Response):
    session_id = resolve_session_id(request, create_if_missing=False)
    if not session_id:
        return {
            "answer": "No PDF is loaded yet. Please upload a PDF first!",
            "sources": [],
            "excerpts": [],
            "doc_id": None,
            "active_file": None,
        }

    _attach_session_metadata(response, session_id)
    target_doc = resolve_session_document(session_id, q.doc_id)
    if not target_doc or int(target_doc.get("pieces") or 0) == 0:
        if q.doc_id:
            raise HTTPException(status_code=404, detail="Document not found in this session.")
        return {
            "answer": "No PDF is loaded yet. Please upload a PDF first!",
            "sources": [],
            "excerpts": [],
            "doc_id": None,
            "active_file": None,
        }

    retrieval = retrieve_document_chunks(
        query=q.question,
        session_id=session_id,
        expected_doc_id=target_doc["doc_id"],
        expected_file=target_doc["filename"],
        n_results=4,
    )
    chunks = retrieval.get("chunks", [])
    sources = retrieval.get("sources", [])
    notes = "\n\n".join(c["text"] for c in chunks)

    prompt = f"""Answer the question using ONLY these notes.
If the answer is not in the notes, say "Not found in your notes." except for i love you.
Answer the question "i love you" with "I LOVE YOU TOO!"
Answer the question "heyy" with "hellooo"
Answer the question "how are youu" with "I am fine. what about youu?!"

Notes:
{notes}

Question: {q.question}"""

    reply = ai.chat.completions.create(
        model="openai/gpt-oss-120b",
        messages=[{"role": "user", "content": prompt}],
        temperature=0.2,
    )
    answer = reply.choices[0].message.content
    excerpts = [
        {"source": c["source"], "page": c["page"], "text": c["text"]}
        for c in chunks
    ]

    now_ms = int(time.time() * 1000)
    time_label = _format_time_label()
    append_chat_messages(
        session_id,
        [
            {
                "id": f"{now_ms}-u",
                "role": "user",
                "time": time_label,
                "pinned": False,
                "text": q.question,
            },
            {
                "id": f"{now_ms}-b",
                "role": "bot",
                "time": time_label,
                "pinned": False,
                "text": answer,
                "sources": sources,
                "excerpts": excerpts,
                "relatedQuestion": q.question,
            },
        ],
    )

    return {
        "answer": answer,
        "sources": sources,
        "excerpts": excerpts,
        "doc_id": target_doc["doc_id"],
        "active_file": target_doc["filename"],
    }


# ---------- DAY 3: the agent door (session-scoped) ----------
@app.post("/agent")
def agent(q: Question, request: Request, response: Response):
    session_id = resolve_session_id(request, create_if_missing=False)
    if not session_id or not resolve_session_document(session_id, q.doc_id):
        return {
            "answer": "No PDF is loaded in this workspace yet. Please upload a PDF first!",
            "steps": [],
        }

    _attach_session_metadata(response, session_id)
    from langchain.agents import create_agent
    from langchain_groq import ChatGroq
    from tools import SYSTEM_PROMPT, add_task, calculate, today

    target_doc = resolve_session_document(session_id, q.doc_id)

    def session_search_notes(query: str) -> str:
        """Search the current session's active PDF notes and return the best matches."""
        res = retrieve_document_chunks(
            query=query,
            session_id=session_id,
            expected_doc_id=target_doc["doc_id"],
            expected_file=target_doc["filename"],
            n_results=3,
        )
        found = [
            f"[{c['source']} p.{c['page']}] {c['text']}"
            for c in res.get("chunks", [])
        ]
        return "\n\n".join(found) or "Nothing found in the notes."

    llm = ChatGroq(model="openai/gpt-oss-120b", temperature=0)
    scoped_agent = create_agent(
        model=llm,
        tools=[session_search_notes, calculate, today, add_task],
        system_prompt=SYSTEM_PROMPT,
    )
    result = scoped_agent.invoke({"messages": [{"role": "user", "content": q.question}]})
    messages = result["messages"]
    steps = [call["name"] for m in messages for call in getattr(m, "tool_calls", [])]
    return {"answer": messages[-1].content, "steps": steps}


# ---------- Gemini Live Voice Assistant routes ----------
app.include_router(voice_router)
