import { useCallback, useEffect, useRef, useState } from "react";
import "./App.css";
import { VoiceAssistant } from "./components/VoiceAssistant/VoiceAssistant";
import { VoiceAssistantButton } from "./components/VoiceAssistant/VoiceAssistantButton";
import { getOrCreateSessionId, sessionHeaders } from "./utils/session";

const API = import.meta.env.PROD ? "/api" : "http://localhost:8000";

const STUDY_ACTIONS = [
  { label: "Summarize", prompt: "Summarize the main points of this document." },
  { label: "Key Takeaways", prompt: "List the top key takeaways in bullet points." },
  { label: "Quiz Me", prompt: "Create 3 short quiz questions with answers based on these notes." },
  { label: "Key Terms", prompt: "Extract the most important terms, skills, or concepts mentioned." },
];

const FOLLOWUP_CHIPS = [
  { label: "Explain simpler", suffix: "Explain this in simpler terms." },
  { label: "Bullet points", suffix: "Summarize the answer in concise bullet points." },
  { label: "More detail", suffix: "Give more specific details from the notes." },
];

function groupExcerptsBySource(sources = [], excerpts = []) {
  const map = new Map();
  for (const s of sources) {
    const key = `${s.source} · p.${s.page}`;
    if (!map.has(key)) {
      map.set(key, { key, source: s.source, page: s.page, texts: [] });
    }
  }
  for (const ex of excerpts) {
    const key = `${ex.source} · p.${ex.page}`;
    if (!map.has(key)) {
      map.set(key, { key, source: ex.source, page: ex.page, texts: [] });
    }
    if (ex.text && !map.get(key).texts.includes(ex.text)) {
      map.get(key).texts.push(ex.text);
    }
  }
  return Array.from(map.values());
}

function formatTime(date = new Date()) {
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function App() {
  const [question, setQuestion] = useState("");
  const [messages, setMessages] = useState([]);
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [showPinnedOnly, setShowPinnedOnly] = useState(false);
  const [copiedId, setCopiedId] = useState(null);
  const [openSources, setOpenSources] = useState({});
  const [voiceOpen, setVoiceOpen] = useState(false);
  const [toast, setToast] = useState("");
  const [mobileTab, setMobileTab] = useState("chat");
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const [sessionId] = useState(() => getOrCreateSessionId());
  const [backendStatus, setBackendStatus] = useState({
    online: null,
    pieces: 0,
    activeFile: null,
    activeDocId: null,
    documents: [],
  });

  const chatEndRef = useRef(null);
  const textareaRef = useRef(null);
  const dragCounter = useRef(0);
  const toastTimer = useRef(null);

  const showToast = useCallback((msg) => {
    setToast(msg);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(""), 2400);
  }, []);

  const syncWorkspaceState = useCallback((data) => {
    setBackendStatus({
      online: true,
      pieces: data.pieces ?? 0,
      activeFile: data.active_file ?? null,
      activeDocId: data.active_doc_id ?? null,
      documents: Array.isArray(data.documents) ? data.documents : [],
    });
  }, []);

  const checkHealth = useCallback(async () => {
    try {
      const res = await fetch(`${API}/`, {
        headers: sessionHeaders(sessionId),
      });
      if (!res.ok) throw new Error("Unhealthy");
      const data = await res.json();
      syncWorkspaceState(data);
    } catch {
      setBackendStatus({
        online: false,
        pieces: 0,
        activeFile: null,
        activeDocId: null,
        documents: [],
      });
    }
  }, [sessionId, syncWorkspaceState]);

  useEffect(() => {
    let cancelled = false;
    const headers = sessionHeaders(sessionId);
    Promise.all([
      fetch(`${API}/`, { headers }).then((res) => {
        if (!res.ok) throw new Error("Unhealthy");
        return res.json();
      }),
      fetch(`${API}/chat/history`, { headers })
        .then((res) => (res.ok ? res.json() : { messages: [] }))
        .catch(() => ({ messages: [] })),
    ])
      .then(([workspaceData, historyData]) => {
        if (!cancelled) {
          syncWorkspaceState(workspaceData);
          const restored = Array.isArray(historyData?.messages)
            ? historyData.messages.map((m) => ({
                ...m,
                time: m.time || formatTime(),
              }))
            : [];
          if (restored.length > 0) {
            setMessages(restored);
          }
        }
      })
      .catch(() => {
        if (!cancelled) {
          setBackendStatus({
            online: false,
            pieces: 0,
            activeFile: null,
            activeDocId: null,
            documents: [],
          });
        }
      });
    return () => {
      cancelled = true;
      if (toastTimer.current) clearTimeout(toastTimer.current);
    };
  }, [sessionId, syncWorkspaceState]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, loading, uploading]);

  useEffect(() => {
    const vv = window.visualViewport;
    const root = document.documentElement;

    function syncViewport() {
      const isCompact = window.innerWidth <= 768;
      if (vv && isCompact) {
        root.style.setProperty("--app-height", `${vv.height}px`);
        const isKb = vv.height < window.innerHeight * 0.78;
        setKeyboardOpen(isKb);
        if (isKb) {
          chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
        }
      } else {
        root.style.removeProperty("--app-height");
        setKeyboardOpen(false);
      }
      if (!isCompact) {
        setMobileMenuOpen(false);
      }
    }

    syncViewport();
    vv?.addEventListener("resize", syncViewport);
    window.addEventListener("resize", syncViewport);
    return () => {
      vv?.removeEventListener("resize", syncViewport);
      window.removeEventListener("resize", syncViewport);
      root.style.removeProperty("--app-height");
    };
  }, []);

  function resizeTextarea(el) {
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 130)}px`;
  }

  function addMessage(msg) {
    setMessages((prev) => [
      ...prev,
      {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        time: formatTime(),
        pinned: false,
        ...msg,
      },
    ]);
  }

  async function askQuestion(promptText) {
    const textToAsk = (promptText ?? question).trim();
    if (!textToAsk || loading || uploading) return;

    setShowPinnedOnly(false);
    addMessage({ role: "user", text: textToAsk });
    if (!promptText) {
      setQuestion("");
      if (textareaRef.current) textareaRef.current.style.height = "auto";
    }
    setLoading(true);

    try {
      const res = await fetch(`${API}/ask`, {
        method: "POST",
        headers: sessionHeaders(sessionId, { "Content-Type": "application/json" }),
        body: JSON.stringify({
          question: textToAsk,
          doc_id: backendStatus.activeDocId,
        }),
      });
      if (!res.ok) throw new Error("Server error");
      const data = await res.json();
      addMessage({
        role: "bot",
        text: data.answer,
        sources: data.sources ?? [],
        excerpts: data.excerpts ?? [],
        relatedQuestion: textToAsk,
      });
      setBackendStatus((prev) => ({ ...prev, online: true }));
    } catch {
      addMessage({
        role: "bot",
        error: true,
        text: "Could not reach the backend server. Please retry in a moment.",
      });
      setBackendStatus((prev) => ({ ...prev, online: false }));
    } finally {
      setLoading(false);
    }
  }

  async function uploadFile(file) {
    if (!file) return;
    if (!file.name.toLowerCase().endsWith(".pdf")) {
      addMessage({
        role: "bot",
        error: true,
        text: "Only PDF files are supported right now.",
      });
      return;
    }

    const form = new FormData();
    form.append("file", file);
    setUploading(true);
    setShowPinnedOnly(false);
    setOpenSources({});

    try {
      const res = await fetch(`${API}/upload`, {
        method: "POST",
        headers: sessionHeaders(sessionId),
        body: form,
      });
      if (!res.ok) throw new Error("Upload failed");
      const data = await res.json();
      if (data.pieces > 0) {
        setMessages([
          {
            id: `${Date.now()}-upload`,
            role: "bot",
            time: formatTime(),
            pinned: false,
            isSystem: true,
            text: data.message,
          },
        ]);
        setBackendStatus({
          online: true,
          pieces: data.pieces ?? 0,
          activeFile: data.filename ?? file.name,
          activeDocId: data.doc_id ?? null,
          documents: Array.isArray(data.documents) ? data.documents : [],
        });
        showToast(`Loaded ${data.filename ?? file.name}`);
      } else {
        addMessage({
          role: "bot",
          error: true,
          text: data.message || `No readable text was found in ${file.name}.`,
        });
      }
      setMobileTab("chat");
      setMobileMenuOpen(false);
    } catch {
      addMessage({
        role: "bot",
        error: true,
        text: `Failed to upload ${file.name}. Is the backend running?`,
      });
    } finally {
      setUploading(false);
    }
  }

  async function handleSelectDocument(docId) {
    if (!docId || loading || uploading) return;
    try {
      const res = await fetch(`${API}/documents/${encodeURIComponent(docId)}/select`, {
        method: "POST",
        headers: sessionHeaders(sessionId),
      });
      if (!res.ok) throw new Error("Select failed");
      const data = await res.json();
      syncWorkspaceState(data);
      setOpenSources({});
      if (data.active_file) {
        showToast(`Switched to ${data.active_file}`);
      }
    } catch {
      showToast("Could not switch PDF");
    }
  }

  async function handleDeleteDocument(docId) {
    if (!docId || loading || uploading) return;
    try {
      const res = await fetch(`${API}/documents/${encodeURIComponent(docId)}`, {
        method: "DELETE",
        headers: sessionHeaders(sessionId),
      });
      if (!res.ok) throw new Error("Delete failed");
      const data = await res.json();
      syncWorkspaceState(data);
      setOpenSources({});
      if (!data.active_doc_id) {
        setMessages([]);
        setShowPinnedOnly(false);
      }
      showToast("PDF removed from workspace");
    } catch {
      showToast("Could not remove PDF");
    }
  }

  async function handleUnloadPdf() {
    if (loading || uploading) return;
    if (backendStatus.activeDocId) {
      await handleDeleteDocument(backendStatus.activeDocId);
      return;
    }
    try {
      const res = await fetch(`${API}/clear`, {
        method: "POST",
        headers: sessionHeaders(sessionId),
      });
      if (!res.ok) throw new Error("Failed to clear");
      const data = await res.json();
      syncWorkspaceState(data);
      setMessages([]);
      setOpenSources({});
      setShowPinnedOnly(false);
      showToast("PDF unloaded");
    } catch {
      showToast("Could not unload PDF");
    }
  }

  function handleClearChat() {
    setMessages([]);
    setShowPinnedOnly(false);
    fetch(`${API}/chat/history`, {
      method: "DELETE",
      headers: sessionHeaders(sessionId),
    }).catch(() => {});
  }

  function getPreviewUrl(docId) {
    return `${API}/documents/${encodeURIComponent(docId)}/preview?session_id=${encodeURIComponent(sessionId)}`;
  }

  async function handleCopy(id, text) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      showToast("Copied to clipboard");
      setTimeout(() => {
        setCopiedId((curr) => (curr === id ? null : curr));
      }, 1600);
    } catch {
      showToast("Copy failed");
    }
  }

  function togglePin(id) {
    setMessages((prev) => {
      const next = prev.map((m) => (m.id === id ? { ...m, pinned: !m.pinned } : m));
      fetch(`${API}/chat/history`, {
        method: "PUT",
        headers: sessionHeaders(sessionId, { "Content-Type": "application/json" }),
        body: JSON.stringify({ messages: next }),
      }).catch(() => {});
      return next;
    });
  }

  function toggleSourceExcerpt(msgId, sourceKey) {
    setOpenSources((prev) => ({
      ...prev,
      [msgId]: prev[msgId] === sourceKey ? null : sourceKey,
    }));
  }

  function handleExport() {
    if (messages.length === 0) return;
    const title = backendStatus.activeFile
      ? `# Ask My Notes — ${backendStatus.activeFile}\n\n`
      : "# Ask My Notes — Chat Export\n\n";
    const body = messages
      .map((m) => {
        const who = m.role === "user" ? "You" : "Notes AI";
        return `### ${who} (${m.time})\n${m.text}\n`;
      })
      .join("\n");
    const blob = new Blob([title + body], { type: "text/markdown" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "ask-my-notes-export.md";
    a.click();
    URL.revokeObjectURL(url);
    showToast("Exported ask-my-notes-export.md");
  }

  function handleFileInput(e) {
    const file = e.target.files?.[0];
    e.target.value = "";
    uploadFile(file);
  }

  function handleDragEnter(e) {
    e.preventDefault();
    dragCounter.current += 1;
    if (e.dataTransfer?.types?.includes("Files")) {
      setDragging(true);
    }
  }

  function handleDragLeave(e) {
    e.preventDefault();
    dragCounter.current -= 1;
    if (dragCounter.current <= 0) {
      dragCounter.current = 0;
      setDragging(false);
    }
  }

  function handleDragOver(e) {
    e.preventDefault();
  }

  function handleDrop(e) {
    e.preventDefault();
    dragCounter.current = 0;
    setDragging(false);
    const file = e.dataTransfer?.files?.[0];
    uploadFile(file);
  }

  function handleKeyDown(e) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      askQuestion();
      return;
    }
    if (e.key === "ArrowUp" && !question) {
      const lastUserMsg = [...messages].reverse().find((m) => m.role === "user");
      if (lastUserMsg) {
        e.preventDefault();
        setQuestion(lastUserMsg.text);
        setTimeout(() => resizeTextarea(textareaRef.current), 0);
      }
    }
  }

  const busy = loading || uploading;
  const pinnedCount = messages.filter((m) => m.pinned).length;
  const visibleMessages = showPinnedOnly
    ? messages.filter((m) => m.pinned)
    : messages;
  const lastBotMsgId = [...messages]
    .reverse()
    .find((m) => m.role === "bot" && !m.error && !m.isSystem)?.id;
  const collectedSources = groupExcerptsBySource(
    messages.flatMap((m) => m.sources ?? []),
    messages.flatMap((m) => m.excerpts ?? [])
  );

  return (
    <div
      className={`app-shell${keyboardOpen ? " keyboard-open" : ""}`}
      onDragEnter={handleDragEnter}
      onDragLeave={handleDragLeave}
      onDragOver={handleDragOver}
      onDrop={handleDrop}
    >
      {dragging && (
        <div className="drop-overlay">
          <div className="drop-card">
            Drop PDF to switch active notes
            <span>Previous notes will be replaced automatically</span>
          </div>
        </div>
      )}

      {toast && <div className="toast">{toast}</div>}

      <header className="app-header">
        <div className="brand">
          <div className="brand-icon" aria-hidden="true">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
              <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" />
              <path d="M8 7h8M8 11h6" />
            </svg>
          </div>
          <div className="brand-text">
            <h1>Ask My Notes</h1>
            <p>PDF Question &amp; Answer Assistant</p>
          </div>
        </div>

        <div className="header-actions">
          {backendStatus.online === false ? (
            <button
              type="button"
              className="status-pill offline"
              onClick={checkHealth}
              title="Click to retry connection"
            >
              <span className="status-dot" />
              Offline · Retry
            </button>
          ) : (
            <div className="status-group">
              <div className="status-pill" title={backendStatus.activeFile ?? ""}>
                <span className="status-dot" />
                {backendStatus.online === null
                  ? "Connecting..."
                  : backendStatus.activeFile
                    ? `${backendStatus.activeFile} · ${backendStatus.pieces} chunks`
                    : "No PDF loaded"}
              </div>
              {backendStatus.activeFile && backendStatus.activeDocId && (
                <>
                  <a
                    className="preview-btn"
                    href={getPreviewUrl(backendStatus.activeDocId)}
                    target="_blank"
                    rel="noopener noreferrer"
                    title="Preview active PDF"
                    aria-label="Preview active PDF"
                  >
                    ↗
                  </a>
                  <button
                    type="button"
                    className="unload-btn"
                    onClick={handleUnloadPdf}
                    title="Remove current PDF"
                    aria-label="Remove current PDF"
                  >
                    ✕
                  </button>
                </>
              )}
            </div>
          )}

          {pinnedCount > 0 && (
            <button
              type="button"
              className={`header-btn desktop-only-action${showPinnedOnly ? " active" : ""}`}
              onClick={() => setShowPinnedOnly((v) => !v)}
            >
              ★ Saved ({pinnedCount})
            </button>
          )}

          {messages.length > 0 && (
            <>
              <button
                type="button"
                className="header-btn desktop-only-action"
                onClick={handleExport}
                title="Download conversation as Markdown"
              >
                Export
              </button>
              <button
                type="button"
                className="header-btn desktop-only-action"
                onClick={handleClearChat}
              >
                Clear
              </button>
            </>
          )}

          <button
            type="button"
            className={`mobile-menu-toggle${mobileMenuOpen ? " active" : ""}`}
            onClick={() => setMobileMenuOpen((v) => !v)}
            aria-expanded={mobileMenuOpen}
            aria-controls="mobile-nav-drawer"
            aria-label={mobileMenuOpen ? "Close menu" : "Open menu"}
          >
            {mobileMenuOpen ? (
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            ) : (
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                <line x1="3" y1="6" x2="21" y2="6" />
                <line x1="3" y1="12" x2="21" y2="12" />
                <line x1="3" y1="18" x2="21" y2="18" />
              </svg>
            )}
          </button>
        </div>
      </header>

      {mobileMenuOpen && (
        <nav id="mobile-nav-drawer" className="mobile-nav-drawer" aria-label="Mobile actions">
          <button
            type="button"
            className="mobile-nav-item"
            disabled={uploading}
            onClick={() => {
              setMobileMenuOpen(false);
              setVoiceOpen(true);
            }}
          >
            Voice Assistant
          </button>

          {pinnedCount > 0 && (
            <button
              type="button"
              className={`mobile-nav-item${showPinnedOnly ? " active" : ""}`}
              onClick={() => {
                setShowPinnedOnly((v) => !v);
                setMobileTab("chat");
                setMobileMenuOpen(false);
              }}
            >
              ★ Saved ({pinnedCount})
            </button>
          )}

          {messages.length > 0 && (
            <>
              <button
                type="button"
                className="mobile-nav-item"
                onClick={() => {
                  handleExport();
                  setMobileMenuOpen(false);
                }}
              >
                Export Chat
              </button>
              <button
                type="button"
                className="mobile-nav-item"
                onClick={() => {
                  handleClearChat();
                  setMobileMenuOpen(false);
                }}
              >
                Clear Chat
              </button>
            </>
          )}

          {backendStatus.activeFile && (
            <button
              type="button"
              className="mobile-nav-item danger"
              disabled={busy}
              onClick={() => {
                handleUnloadPdf();
                setMobileMenuOpen(false);
              }}
            >
              Unload PDF
            </button>
          )}
        </nav>
      )}

      <div className="mobile-tabs" role="tablist" aria-label="Workspace view">
        <button
          type="button"
          role="tab"
          aria-selected={mobileTab === "chat"}
          className={`mobile-tab-btn${mobileTab === "chat" ? " active" : ""}`}
          onClick={() => setMobileTab("chat")}
        >
          Chat{messages.length > 0 ? ` (${messages.length})` : ""}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mobileTab === "pdf"}
          className={`mobile-tab-btn${mobileTab === "pdf" ? " active" : ""}`}
          onClick={() => setMobileTab("pdf")}
        >
          PDF &amp; Notes{backendStatus.activeFile ? ` · ${backendStatus.pieces}` : ""}
        </button>
      </div>

      {backendStatus.documents.length > 1 && (
        <div className={`quick-bar session-docs-bar${mobileTab !== "chat" ? " mobile-hidden" : ""}`}>
          <span className="quick-bar-label">Your PDFs</span>
          {backendStatus.documents.map((doc) => (
            <div key={doc.doc_id} className={`doc-chip-group${doc.is_active ? " active" : ""}`}>
              <button
                type="button"
                className="doc-chip-btn"
                disabled={busy}
                onClick={() => handleSelectDocument(doc.doc_id)}
                title={doc.filename}
              >
                {doc.filename}
              </button>
              <a
                className="doc-chip-action"
                href={getPreviewUrl(doc.doc_id)}
                target="_blank"
                rel="noopener noreferrer"
                title={`Preview ${doc.filename}`}
                aria-label={`Preview ${doc.filename}`}
              >
                ↗
              </a>
              <button
                type="button"
                className="doc-chip-action danger"
                disabled={busy}
                onClick={() => handleDeleteDocument(doc.doc_id)}
                title={`Delete ${doc.filename}`}
                aria-label={`Delete ${doc.filename}`}
              >
                ✕
              </button>
            </div>
          ))}
        </div>
      )}

      {backendStatus.activeFile && messages.length > 0 && (
        <div className={`quick-bar${mobileTab !== "chat" ? " mobile-hidden" : ""}`}>
          <span className="quick-bar-label">Quick ask</span>
          {STUDY_ACTIONS.map((action) => (
            <button
              key={action.label}
              type="button"
              className="quick-pill"
              disabled={busy}
              onClick={() => askQuestion(action.prompt)}
            >
              {action.label}
            </button>
          ))}
        </div>
      )}

      {mobileTab === "pdf" && (
        <section className="mobile-pdf-panel" aria-label="PDF document and matched notes">
          <div className="mobile-pdf-card">
            <div className="mobile-pdf-meta">
              <span className="mobile-pdf-kicker">Active Document</span>
              <h3>{backendStatus.activeFile ?? "No PDF loaded"}</h3>
              <p>
                {backendStatus.online === false
                  ? "Backend offline · tap Retry in header"
                  : backendStatus.activeFile
                    ? `${backendStatus.pieces} indexed chunks ready for Q&A and Voice`
                    : "Upload a PDF below to index notes for chat and voice."}
              </p>
            </div>
            {backendStatus.activeFile && backendStatus.activeDocId && (
              <div className="mobile-pdf-actions">
                <a
                  className="header-btn"
                  href={getPreviewUrl(backendStatus.activeDocId)}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Preview PDF
                </a>
                <button
                  type="button"
                  className="header-btn"
                  disabled={busy}
                  onClick={handleUnloadPdf}
                >
                  Delete PDF
                </button>
              </div>
            )}
          </div>

          {backendStatus.documents.length > 0 && (
            <div className="mobile-pdf-section">
              <h4>Your Workspace PDFs ({backendStatus.documents.length})</h4>
              <div className="mobile-docs-list">
                {backendStatus.documents.map((doc) => (
                  <div key={doc.doc_id} className={`mobile-doc-row${doc.is_active ? " active" : ""}`}>
                    <button
                      type="button"
                      className="mobile-doc-select"
                      disabled={busy}
                      onClick={() => handleSelectDocument(doc.doc_id)}
                    >
                      <span className="mobile-doc-name">{doc.filename}</span>
                      <span className="mobile-doc-meta">
                        {doc.pieces} chunks{doc.is_active ? " · Active" : ""}
                      </span>
                    </button>
                    <a
                      className="header-btn"
                      href={getPreviewUrl(doc.doc_id)}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={`Preview ${doc.filename}`}
                    >
                      Preview
                    </a>
                    <button
                      type="button"
                      className="header-btn"
                      disabled={busy}
                      onClick={() => handleDeleteDocument(doc.doc_id)}
                      aria-label={`Delete ${doc.filename}`}
                    >
                      ✕
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          <label className={`upload-dropzone${busy ? " disabled" : ""}`} htmlFor="pdf-upload-panel">
            <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
              <polyline points="17 8 12 3 7 8" />
              <line x1="12" y1="3" x2="12" y2="15" />
            </svg>
            <strong>
              {uploading
                ? "Indexing PDF..."
                : backendStatus.activeFile
                  ? "Switch to a different PDF"
                  : "Upload a PDF document"}
            </strong>
            <span>Uploading replaces the previous PDF automatically</span>
            <input
              id="pdf-upload-panel"
              name="pdf-upload-panel"
              type="file"
              accept=".pdf"
              hidden
              disabled={busy}
              onChange={handleFileInput}
            />
          </label>

          {backendStatus.activeFile && (
            <div className="mobile-pdf-section">
              <h4>Quick Study Prompts</h4>
              <div className="starter-grid">
                {STUDY_ACTIONS.map((action) => (
                  <button
                    key={action.label}
                    type="button"
                    className="starter-chip"
                    disabled={busy}
                    onClick={() => {
                      setMobileTab("chat");
                      askQuestion(action.prompt);
                    }}
                  >
                    {action.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {collectedSources.length > 0 && (
            <div className="mobile-pdf-section">
              <h4>Matched Passages ({collectedSources.length})</h4>
              <div className="mobile-excerpts-list">
                {collectedSources.map((src) => (
                  <div key={src.key} className="excerpt-drawer">
                    <div className="excerpt-title">
                      <span>{src.key}</span>
                    </div>
                    {src.texts.length > 0 ? (
                      src.texts.map((snippet, idx) => (
                        <p
                          key={idx}
                          style={{
                            marginTop: idx > 0 ? "8px" : 0,
                            paddingTop: idx > 0 ? "8px" : 0,
                            borderTop:
                              idx > 0 ? "1px dashed var(--accent-border)" : "none",
                          }}
                        >
                          “{snippet}”
                        </p>
                      ))
                    ) : (
                      <p>Referenced page citation from your active PDF.</p>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>
      )}

      <main className={`chat-panel${mobileTab !== "chat" ? " mobile-hidden" : ""}`}>
        {visibleMessages.length === 0 && !busy ? (
          <div className="welcome-state">
            <div className="welcome-badge">
              {backendStatus.activeFile
                ? `Active PDF: ${backendStatus.activeFile}`
                : "Interactive PDF Assistant"}
            </div>
            <h2>
              {backendStatus.activeFile ? (
                <>
                  Ready to explore <span>your notes</span>
                </>
              ) : (
                <>
                  Upload a <span>PDF</span> to get started
                </>
              )}
            </h2>
            <p>
              {backendStatus.activeFile
                ? "Pick a quick prompt below or type any question. Click source tags on answers to inspect the exact matching passage."
                : "Drop a PDF anywhere on this page or click below. Each new upload automatically replaces the previous document."}
            </p>

            {backendStatus.activeFile ? (
              <div className="starter-grid">
                {STUDY_ACTIONS.map((action) => (
                  <button
                    key={action.label}
                    type="button"
                    className="starter-chip"
                    onClick={() => askQuestion(action.prompt)}
                  >
                    {action.label}
                  </button>
                ))}
              </div>
            ) : (
              <label className="upload-dropzone" htmlFor="pdf-upload-welcome">
                <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                  <polyline points="17 8 12 3 7 8" />
                  <line x1="12" y1="3" x2="12" y2="15" />
                </svg>
                <strong>Click to choose a PDF</strong>
                <span>or drag and drop your file anywhere here</span>
                <input
                  id="pdf-upload-welcome"
                  name="pdf-upload-welcome"
                  type="file"
                  accept=".pdf"
                  hidden
                  disabled={busy}
                  onChange={handleFileInput}
                />
              </label>
            )}
          </div>
        ) : (
          <>
            {visibleMessages.map((m) => {
              const groupedSources = groupExcerptsBySource(m.sources, m.excerpts);
              const activeSourceKey = openSources[m.id];
              const activeSourceObj = groupedSources.find(
                (s) => s.key === activeSourceKey
              );
              const isLatestBot = m.id === lastBotMsgId;

              return (
                <div
                  key={m.id}
                  className={`msg-row ${m.role}${m.error ? " error" : ""}${
                    m.pinned ? " pinned" : ""
                  }`}
                >
                  <div className="msg-header">
                    <span className="msg-label">
                      {m.role === "user" ? "YOU" : "NOTES AI"}
                    </span>
                    <span className="msg-time">{m.time}</span>
                  </div>

                  <div className="msg-bubble">
                    <p>{m.text}</p>

                    {groupedSources.length > 0 && (
                      <div className="sources-section">
                        <div className="sources-list">
                          <span className="sources-hint">Sources:</span>
                          {groupedSources.map((src) => (
                            <button
                              key={src.key}
                              type="button"
                              className={`source-chip${
                                activeSourceKey === src.key ? " active" : ""
                              }`}
                              onClick={() => toggleSourceExcerpt(m.id, src.key)}
                              title={
                                src.texts.length > 0
                                  ? "Click to view matched PDF text"
                                  : src.key
                              }
                            >
                              {src.key}
                            </button>
                          ))}
                        </div>

                        {activeSourceObj && activeSourceObj.texts.length > 0 && (
                          <div className="excerpt-drawer">
                            <div className="excerpt-title">
                              <span>Matched excerpt · {activeSourceObj.key}</span>
                              <button
                                type="button"
                                className="excerpt-close"
                                onClick={() =>
                                  toggleSourceExcerpt(m.id, activeSourceObj.key)
                                }
                                aria-label="Close excerpt"
                              >
                                ✕
                              </button>
                            </div>
                            {activeSourceObj.texts.map((snippet, idx) => (
                              <p
                                key={idx}
                                style={{
                                  marginTop: idx > 0 ? "8px" : 0,
                                  paddingTop: idx > 0 ? "8px" : 0,
                                  borderTop:
                                    idx > 0 ? "1px dashed var(--accent-border)" : "none",
                                }}
                              >
                                “{snippet}”
                              </p>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {m.role === "bot" && !m.error && !m.isSystem && (
                    <>
                      <div className="msg-actions">
                        <button
                          type="button"
                          className="msg-action-btn"
                          onClick={() => handleCopy(m.id, m.text)}
                        >
                          {copiedId === m.id ? "Copied ✓" : "Copy"}
                        </button>
                        <button
                          type="button"
                          className={`msg-action-btn${m.pinned ? " active" : ""}`}
                          onClick={() => togglePin(m.id)}
                        >
                          {m.pinned ? "★ Saved" : "☆ Save"}
                        </button>
                      </div>

                      {isLatestBot && (
                        <div className="followup-row">
                          {FOLLOWUP_CHIPS.map((chip) => (
                            <button
                              key={chip.label}
                              type="button"
                              className="followup-chip"
                              disabled={busy}
                              onClick={() =>
                                askQuestion(
                                  m.relatedQuestion
                                    ? `${m.relatedQuestion} (${chip.suffix})`
                                    : chip.suffix
                                )
                              }
                            >
                              + {chip.label}
                            </button>
                          ))}
                        </div>
                      )}
                    </>
                  )}
                </div>
              );
            })}

            {busy && (
              <div className="msg-row bot">
                <div className="msg-header">
                  <span className="msg-label">
                    {uploading ? "INDEXING PDF" : "NOTES AI"}
                  </span>
                </div>
                <div className="msg-bubble">
                  <div className="thinking-dots" aria-label="Processing">
                    <span />
                    <span />
                    <span />
                  </div>
                </div>
              </div>
            )}
            <div ref={chatEndRef} />
          </>
        )}
      </main>

      <div className={`dock-wrapper${mobileTab !== "chat" ? " mobile-hidden" : ""}`}>
        <div className="ask-dock">
          <label
            className={`upload-btn${busy ? " disabled" : ""}`}
            htmlFor="pdf-upload-dock"
            title={
              uploading
                ? "Uploading PDF"
                : backendStatus.activeFile
                  ? "Switch PDF"
                  : "Upload PDF"
            }
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
              <polyline points="17 8 12 3 7 8" />
              <line x1="12" y1="3" x2="12" y2="15" />
            </svg>
            <span>
              {uploading
                ? "Uploading..."
                : backendStatus.activeFile
                  ? "Switch PDF"
                  : "Upload PDF"}
            </span>
            <input
              id="pdf-upload-dock"
              name="pdf-upload-dock"
              type="file"
              accept=".pdf"
              hidden
              disabled={busy}
              onChange={handleFileInput}
            />
          </label>

          <textarea
            id="ask-question-input"
            name="question"
            ref={textareaRef}
            rows={1}
            className="ask-textarea"
            value={question}
            onChange={(e) => {
              setQuestion(e.target.value);
              resizeTextarea(e.target);
            }}
            onKeyDown={handleKeyDown}
            placeholder={
              backendStatus.activeFile
                ? `Ask anything about ${backendStatus.activeFile}...`
                : "Upload a PDF first, or type a question..."
            }
            disabled={busy}
          />

          {question && !busy && (
            <button
              type="button"
              className="input-clear-btn"
              onClick={() => {
                setQuestion("");
                if (textareaRef.current) textareaRef.current.style.height = "auto";
                textareaRef.current?.focus();
              }}
              aria-label="Clear input"
              title="Clear input"
            >
              ✕
            </button>
          )}

          <VoiceAssistantButton
            onClick={() => setVoiceOpen(true)}
            active={voiceOpen}
            disabled={uploading}
          />

          <button
            type="button"
            className="send-btn"
            aria-label="Send question"
            onClick={() => askQuestion()}
            disabled={busy || !question.trim()}
          >
            <span>Ask</span>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4">
              <line x1="22" y1="2" x2="11" y2="13" />
              <polygon points="22 2 15 22 11 13 2 9 22 2" />
            </svg>
          </button>
        </div>

        <div className="dock-hints">
          <span>Enter to send · Shift+Enter for new line · ↑ to recall last question</span>
          <span>Drag &amp; drop PDF anywhere</span>
        </div>
      </div>

      <VoiceAssistant
        isOpen={voiceOpen}
        onClose={() => setVoiceOpen(false)}
        apiUrl={API}
        sessionId={sessionId}
        activeDocId={backendStatus.activeDocId}
        activeFile={backendStatus.activeFile}
        backendOnline={backendStatus.online}
      />
    </div>
  );
}

export default App;
