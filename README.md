# Ask My Notes

A full-stack **Retrieval-Augmented Generation (RAG)** web application that lets you upload a PDF document and ask questions about its contents through an interactive chat interface, returning grounded answers with page-level source citations.

---

## Features

- **Single-PDF Focus:** Uploading a new PDF automatically clears previous chunks in ChromaDB so answers come strictly from the active document.
- **Semantic Vector Search:** Splits PDF pages into overlapping text chunks (`800` characters with `100`-character overlap) and indexes them in a persistent local ChromaDB collection (`my_notes`).
- **Groq LLM Grounded Answers:** Retrieves the top matching chunks (up to 4) and generates answers strictly from your notes using Groq (`openai/gpt-oss-120b`), returning source filenames and page numbers.
- **Interactive React UI (Autumn Theme):**
  - Drag-and-drop or click-to-upload PDF support
  - Live backend status indicator showing the active PDF and indexed chunk count
  - One-click **Quick Ask** prompts (`Summarize`, `Key Takeaways`, `Quiz Me`, `Key Terms`) and follow-up chips (`Explain simpler`, `Bullet points`, `More detail`)
  - Copy answers, bookmark (`Save`) important responses with a `Saved` filter, and export the chat session as a Markdown file (`ask-my-notes-export.md`)
  - Auto-resizing input with `Enter` to send, `Shift+Enter` for a new line, and `↑` to recall the previous question

---

## Tech Stack

| Layer | Technologies |
| --- | --- |
| **Backend** | Python, FastAPI, Uvicorn, ChromaDB, `pypdf`, Groq SDK, `python-dotenv`, `python-multipart` |
| **Frontend** | React 19, Vite 8, CSS, `oxlint` |

---

## Project Structure

```text
ask-my-notes/
├── backend/
│   ├── docs/               # PDF files (source & uploaded PDFs)
│   ├── ingest.py           # PDF parsing, chunking, and ChromaDB storage helpers
│   ├── main.py             # FastAPI app (/, /ask, /upload)
│   ├── requirements.txt    # Python dependencies
│   └── test_search.py      # CLI script to test ChromaDB vector search
├── frontend/
│   ├── index.html          # App entry HTML & Google Fonts
│   ├── package.json        # Frontend scripts and dependencies
│   ├── vite.config.js      # Vite configuration
│   └── src/
│       ├── App.jsx         # Interactive chat & PDF upload UI
│       ├── App.css         # Component layout & autumn styling
│       ├── index.css       # Theme CSS variables & base styles
│       └── main.jsx        # React root mount
└── .gitignore
```

---

## How It Works

1. **Upload & Ingest (`POST /upload`):** The uploaded PDF is saved to `backend/docs/`. `clear_notes()` removes any previous chunks from ChromaDB, and `add_pdf()` extracts text page by page with `pypdf`, cuts it into overlapping 800-character chunks, and upserts them into ChromaDB (`backend/notes_db`).
2. **Retrieve & Answer (`POST /ask`):** ChromaDB queries up to 4 most relevant chunks for the user's question. Those chunks are combined into a grounded prompt sent to Groq's chat completions API (`openai/gpt-oss-120b`, `temperature=0.2`), returning the answer along with source metadata (`source`, `page`).

---

## Getting Started

### Prerequisites

- **Python 3**
- **Node.js** and **npm**
- A **Groq API key** (`GROQ_API_KEY`)

### 1. Backend Setup

Run commands from inside the `backend/` folder (required because `ingest.py` and `main.py` use relative paths `docs/` and `notes_db/`):

```powershell
cd backend
python -m venv venv
.\venv\Scripts\Activate.ps1
pip install -r requirements.txt
```

Create a `backend/.env` file containing your Groq API key:

```env
GROQ_API_KEY=your_groq_api_key_here
```

*(Optional)* Batch-index any PDFs already inside `backend/docs/` from the CLI:

```powershell
python ingest.py
```

Start the FastAPI server (runs on `http://localhost:8000`):

```powershell
uvicorn main:app --reload
```

### 2. Frontend Setup

In a second terminal:

```powershell
cd frontend
npm install
npm run dev
```

> **Windows PowerShell note:** If `npm.ps1` is blocked by execution policy, use `npm.cmd install` and `npm.cmd run dev`.

Open the local URL shown by Vite (typically `http://localhost:5173`) in your browser.

---

## API Endpoints

| Method | Endpoint | Description |
| --- | --- | --- |
| `GET` | `/` | Health check returning `status`, indexed `pieces` count, and `active_file`. |
| `POST` | `/ask` | Accepts `{"question": "..."}` and returns `{"answer": "...", "sources": [...]}`. |
| `POST` | `/upload` | Accepts a multipart PDF `file`, clears previous notes, and indexes the new PDF. |

---

## Useful Commands

- **Test vector search from CLI** (from `backend/`):
  ```powershell
  python test_search.py
  ```
- **Lint & build frontend** (from `frontend/`):
  ```powershell
  npm.cmd run lint
  npm.cmd run build
  ```
