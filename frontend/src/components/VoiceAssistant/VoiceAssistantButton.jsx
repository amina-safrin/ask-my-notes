export function VoiceAssistantButton({ onClick, active, disabled }) {
  return (
    <button
      type="button"
      className={`voice-trigger-btn${active ? " active" : ""}`}
      onClick={onClick}
      disabled={disabled}
      title="Open Gemini Live Voice Assistant"
      aria-label="Open Voice Assistant"
    >
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
        <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z" />
        <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
        <line x1="12" y1="19" x2="12" y2="23" />
        <line x1="8" y1="23" x2="16" y2="23" />
      </svg>
      <span>Voice Assistant</span>
    </button>
  );
}
