const BAR_FACTORS = [0.45, 0.78, 1, 0.65, 0.9, 0.55, 0.82];

export function VoiceWaveform({ status, micLevel }) {
  const isSpeaking = status === "speaking";
  const isListening = status === "listening";
  const isProcessing = status === "processing" || status === "connecting";
  const isMuted = status === "muted";

  return (
    <div className={`voice-waveform state-${status}`} aria-hidden="true">
      {isProcessing ? (
        <div className="voice-processing-dots">
          <span />
          <span />
          <span />
        </div>
      ) : (
        <div className="voice-bars">
          {BAR_FACTORS.map((factor, idx) => {
            const dynamicScale = isListening
              ? Math.max(0.24, Math.min(1, 0.24 + micLevel * factor * 0.9))
              : isMuted
                ? 0.18
                : isSpeaking
                  ? factor
                  : 0.22;

            return (
              <span
                key={idx}
                className="voice-bar"
                style={{
                  transform: `scaleY(${dynamicScale})`,
                  animationDelay: `${idx * 90}ms`,
                }}
              />
            );
          })}
        </div>
      )}
    </div>
  );
}
