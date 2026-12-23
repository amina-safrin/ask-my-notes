# main.py - our backend: the "waiter" between the screen and the AI
import os
from dotenv import load_dotenv
from fastapi import FastAPI, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from groq import Groq
from ingest import add_pdf, clear_notes, collection, get_active_file

load_dotenv()                                  # read the .env file
ai = Groq(api_key=os.getenv("GROQ_API_KEY"))   # the AI brain

app = FastAPI()

# Allow our React page to talk to this backend
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

class Question(BaseModel):
    question: str

@app.get("/")
def home():
    return {
        "status": "running",
        "pieces": collection.count(),
        "active_file": get_active_file(),
    }

@app.post("/ask")
def ask(q: Question):
    count = collection.count()
    if count == 0:
        return {
            "answer": "No PDF is loaded yet. Please upload a PDF first!",
            "sources": [],
        }

    # 1. FIND up to 4 pieces of your notes that match best
    results = collection.query(query_texts=[q.question], n_results=min(4, count))
    pieces = results["documents"][0]
    sources = results["metadatas"][0]

    # 2. ADD the pieces and the question into one message
    notes = "\n\n".join(pieces)
    prompt = f"""Answer the question using ONLY these notes.
If the answer is not in the notes, say "Not found in your notes." except for i love you.
Answer the question "i love you" with "I LOVE YOU TOO!"
Answer the question "heyy" with "hellooo"
Answer the question "how are youu" with "I am fine. what about youu?!"

Notes:
{notes}

Question: {q.question}"""

    # 3. ANSWER: send it all to the AI on Groq
    reply = ai.chat.completions.create(
        model="openai/gpt-oss-120b",
        messages=[{"role": "user", "content": prompt}],
        temperature=0.2,
    )
    answer = reply.choices[0].message.content
    return {"answer": answer, "sources": sources}

# ---------- BONUS: upload a PDF from the web page ----------
@app.post("/upload")
def upload(file: UploadFile):
    os.makedirs("docs", exist_ok=True)
    name = os.path.basename(file.filename)
    path = os.path.join("docs", name)
    with open(path, "wb") as f:
        f.write(file.file.read())

    # Replace previous PDF data so answers come only from this uploaded PDF
    clear_notes()
    count = add_pdf(path)
    if count == 0:
        return {
            "message": f"Cleared previous notes, but no readable text was found in {name}.",
            "filename": name,
            "pieces": 0,
        }
    return {
        "message": f"Loaded {name} ({count} pieces). Ask me anything about {name}!",
        "filename": name,
        "pieces": count,
    }
# ---------- DAY 3: the agent door ----------
from agent_langchain import ask_agent


@app.post("/agent")
def agent(q: Question):
    answer, steps = ask_agent(q.question)
    return {"answer": answer, "steps": steps}


# ---------- Gemini Live Voice Assistant routes ----------
from routes.voice_routes import router as voice_router

app.include_router(voice_router)
