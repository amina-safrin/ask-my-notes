import { VoiceTranscript } from "./VoiceTranscript";
import { VoiceWaveform } from "./VoiceWaveform";
import { useVoiceAssistant } from "../../hooks/useVoiceAssistant";

const STATUS_META = {
  idle: { label: "Ready", detail: "Start Voice Assistant to talk with your PDF" },
  connecting: { label: "Connecting…", detail: "Establishing Gemini Live audio session" },
  listening: { label: "Listening", detail: "Ask a question or interrupt anytime" },
  processing: { label: "Processing", detail: "Checking your PDF notes…" },
  speaking: { label: "Speaking", detail: "Speak anytime to interrupt" },
  muted: { label: "Muted", detail: "Microphone is paused" },
  disconnected: { label: "Disconnected", detail: "Session ended — reconnect anytime" },
  error: { label: "Error", detail: "Voice session stopped" },
};

export function VoiceAssistant({
  isOpen,
  onClose,
  apiUrl,
  sessionId,
  activeDocId,
  activeFile,
  backendOnline,
}) {
  const {
    status,
    error,
    micLevel,
    muted,
    transcript,
    sessionFile,
    startSession,
    endSession,
    toggleMute,
    clearTranscript,
  } = useVoiceAssistant({
    apiUrl,
    sessionId,
    activeDocId,
    activeFile,
    backendOnline,
  });

  if (!isOpen) return null;

  const isSessionActive =
    status === "connecting" ||
    status === "listening" ||
    status === "processing" ||
    status === "speaking" ||
    status === "muted";

  const meta = STATUS_META[status] || STATUS_META.idle;
  const displayFile = sessionFile || activeFile;

  function handleClose() {
    if (isSessionActive) {
      endSession("idle");
    }
    onClose();
  }

  function handlePrimaryMicClick() {
    if (status === "idle" || status === "disconnected" || status === "error") {
      startSession();
    } else if (status !== "connecting") {
      toggleMute();
    }
  }

  return (
    <div
      className="voice-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="voice-assistant-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) handleClose();
      }}
    >
      <section className="voice-modal">
        <header className="voice-header">
          <div className="voice-heading">
            <h2 id="voice-assistant-title">Voice Assistant</h2>
            <p className="voice-doc-pill" title={displayFile || "No PDF selected"}>
              <span className={`voice-doc-dot${displayFile ? " ready" : ""}`} />
              {displayFile ? displayFile : "No PDF selected"}
            </p>
          </div>

          <button
            type="button"
            className="voice-close-btn"
            onClick={handleClose}
            aria-label="Close Voice Assistant"
            title="Close Voice Assistant"
          >
            ✕
          </button>
        </header>

        <div className="voice-stage">
          <div className={`voice-status-badge state-${status}`}>
            <span className="voice-status-dot" />
            <span>{meta.label}</span>
          </div>

          <button
            type="button"
            className={`voice-mic-hero state-${status}`}
            onClick={handlePrimaryMicClick}
            disabled={status === "connecting" || !activeFile}
            aria-label={
              isSessionActive
                ? muted
                  ? "Unmute microphone"
                  : "Mute microphone"
                : "Start Voice Assistant"
            }
          >
            {status === "muted" ? (
              <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <line x1="1" y1="1" x2="23" y2="23" />
                <path d="M9 9v3a3 3 0 0 0 5.12 2.12M15 9.34V4a3 3 0 0 0-5.94-.6" />
                <path d="M17 16.95A7 7 0 0 1 5 12v-2m14 0v2a7 7 0 0 1-.11 1.23" />
                <line x1="12" y1="19" x2="12" y2="23" />
                <line x1="8" y1="23" x2="16" y2="23" />
              </svg>
            ) : (
              <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z" />
                <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
                <line x1="12" y1="19" x2="12" y2="23" />
                <line x1="8" y1="23" x2="16" y2="23" />
              </svg>
            )}
          </button>

          <VoiceWaveform status={status} micLevel={micLevel} />

          <p className="voice-status-detail">
            {!activeFile
              ? "Upload a PDF in the main chat first to start talking."
              : meta.detail}
          </p>
        </div>

        {error && (
          <div className="voice-error-banner" role="alert">
            <span>{error}</span>
            {activeFile && (
              <button
                type="button"
                className="voice-retry-btn"
                onClick={startSession}
              >
                Retry
              </button>
            )}
          </div>
        )}

        <div className="voice-controls">
          {!isSessionActive ? (
            <button
              type="button"
              className="voice-btn primary"
              onClick={startSession}
              disabled={!activeFile}
            >
              {status === "disconnected"
                ? "Reconnect"
                : status === "error"
                  ? "Retry Connection"
                  : "Start Voice Assistant"}
            </button>
          ) : (
            <>
              <button
                type="button"
                className={`voice-btn secondary${muted ? " muted" : ""}`}
                onClick={toggleMute}
                disabled={status === "connecting"}
              >
                {muted ? "Unmute Mic" : "Mute Mic"}
              </button>
              <button
                type="button"
                className="voice-btn danger"
                onClick={() => endSession("idle")}
              >
                End Conversation
              </button>
            </>
          )}

          {transcript.length > 0 && (
            <button
              type="button"
              className="voice-btn ghost"
              onClick={clearTranscript}
            >
              Clear Transcript
            </button>
          )}
        </div>

        <VoiceTranscript transcript={transcript} />
      </section>
    </div>
  );
}
