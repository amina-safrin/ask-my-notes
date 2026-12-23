import { useEffect, useRef } from "react";

export function VoiceTranscript({ transcript }) {
  const endRef = useRef(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [transcript]);

  if (transcript.length === 0) {
    return (
      <div className="voice-transcript empty">
        <p>
          Speak naturally once connected. Your live transcript and cited PDF page
          numbers will appear here.
        </p>
      </div>
    );
  }

  return (
    <div className="voice-transcript" aria-live="polite">
      {transcript.map((entry) => (
        <div key={entry.id} className={`voice-turn ${entry.role}`}>
          <span className="voice-turn-role">
            {entry.role === "user" ? "You" : "Voice Assistant"}
          </span>
          <p className="voice-turn-text">
            {entry.text || (entry.role === "assistant" ? "…" : "")}
          </p>
          {entry.sources?.length > 0 && (
            <div className="voice-turn-sources">
              {entry.sources.map((src) => (
                <span key={`${src.source}-${src.page}`} className="voice-source-tag">
                  {src.source} · p.{src.page}
                </span>
              ))}
            </div>
          )}
        </div>
      ))}
      <div ref={endRef} />
    </div>
  );
}
