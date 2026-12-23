import { useCallback, useEffect, useRef, useState } from "react";
import {
  LiveAudioService,
  arrayBufferToBase64,
} from "../services/liveAudioService";

function toWsBaseUrl(apiHttpUrl) {
  if (apiHttpUrl.startsWith("/")) {
    const wsProto = window.location.protocol === "https:" ? "wss:" : "ws:";
    return `${wsProto}//${window.location.host}${apiHttpUrl}`;
  }
  return apiHttpUrl.replace(/^http/i, "ws");
}

function mergeTranscriptTurn(prev, role, chunkText, finished, pendingSources = []) {
  const clean = chunkText || "";
  if (!clean && pendingSources.length === 0) return prev;

  const last = prev[prev.length - 1];
  if (last && last.role === role && !last.finalized) {
    const mergedSources = [...last.sources];
    for (const src of pendingSources) {
      if (!mergedSources.some((s) => s.source === src.source && s.page === src.page)) {
        mergedSources.push(src);
      }
    }
    const needsSpace =
      last.text &&
      clean &&
      !/\s$/.test(last.text) &&
      !/^[\s.,!?;:']/.test(clean);

    return [
      ...prev.slice(0, -1),
      {
        ...last,
        text: clean ? `${last.text}${needsSpace ? " " : ""}${clean}` : last.text,
        finalized: Boolean(finished),
        sources: mergedSources,
      },
    ];
  }

  return [
    ...prev,
    {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      role,
      text: clean.trimStart(),
      finalized: Boolean(finished),
      sources: [...pendingSources],
    },
  ];
}

export function useVoiceAssistant({
  apiUrl,
  sessionId,
  activeDocId,
  activeFile,
  backendOnline,
}) {
  const [status, setStatus] = useState("idle");
  const [error, setError] = useState("");
  const [micLevel, setMicLevel] = useState(0);
  const [muted, setMuted] = useState(false);
  const [transcript, setTranscript] = useState([]);
  const [sessionFile, setSessionFile] = useState(null);

  const wsRef = useRef(null);
  const audioRef = useRef(null);
  const mutedRef = useRef(false);
  const statusRef = useRef("idle");
  const pendingSourcesRef = useRef([]);
  const manualStopRef = useRef(false);
  const prevActiveDocKeyRef = useRef(activeDocId || activeFile);

  useEffect(() => {
    statusRef.current = status;
  }, [status]);

  const teardownResources = useCallback(() => {
    const ws = wsRef.current;
    wsRef.current = null;
    if (ws) {
      try {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "stop" }));
        }
        ws.onopen = null;
        ws.onmessage = null;
        ws.onerror = null;
        ws.onclose = null;
        ws.close();
      } catch {
        // Ignore close errors
      }
    }

    if (audioRef.current) {
      audioRef.current.cleanup();
      audioRef.current = null;
    }

    mutedRef.current = false;
    pendingSourcesRef.current = [];
  }, []);

  const endSession = useCallback(
    (nextStatus = "idle") => {
      manualStopRef.current = true;
      teardownResources();
      setMuted(false);
      setMicLevel(0);
      setSessionFile(null);
      setStatus(nextStatus);
    },
    [teardownResources]
  );

  // Stop active voice session if the selected PDF changes or is unloaded
  useEffect(() => {
    const currentKey = activeDocId || activeFile;
    const previous = prevActiveDocKeyRef.current;
    prevActiveDocKeyRef.current = currentKey;
    if (previous !== currentKey && wsRef.current) {
      manualStopRef.current = true;
      teardownResources();
      queueMicrotask(() => {
        setMuted(false);
        setMicLevel(0);
        setSessionFile(null);
        setTranscript([]);
        setStatus("idle");
        setError(
          activeFile
            ? `Switched to "${activeFile}". Start a new voice session to ask about it.`
            : "PDF was unloaded. Upload a PDF to use the Voice Assistant."
        );
      });
    }
  }, [activeDocId, activeFile, teardownResources]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      manualStopRef.current = true;
      teardownResources();
    };
  }, [teardownResources]);

  const startSession = useCallback(async () => {
    // Prevent duplicate connections
    if (
      wsRef.current ||
      statusRef.current === "connecting" ||
      statusRef.current === "listening" ||
      statusRef.current === "speaking" ||
      statusRef.current === "processing"
    ) {
      return;
    }

    if (backendOnline === false) {
      setError("Backend server is offline. Start uvicorn on port 8000 and retry.");
      setStatus("error");
      return;
    }

    if (!activeFile) {
      setError("Please upload a PDF document before starting the Voice Assistant.");
      setStatus("error");
      return;
    }

    manualStopRef.current = false;
    setError("");
    setMuted(false);
    mutedRef.current = false;
    setStatus("connecting");
    pendingSourcesRef.current = [];

    // Pre-check backend voice readiness
    try {
      const checkRes = await fetch(`${apiUrl}/voice/status`, {
        headers: sessionId ? { "X-Session-Id": sessionId } : {},
      });
      if (checkRes.ok) {
        const info = await checkRes.json();
        if (!info.ready) {
          setError(info.reason || "Voice Assistant is not ready.");
          setStatus("error");
          return;
        }
      }
    } catch {
      setError("Could not reach the backend server. Check that uvicorn is running.");
      setStatus("error");
      return;
    }

    const audio = new LiveAudioService();
    audioRef.current = audio;

    try {
      await audio.startCapture({
        onMicLevel: (lvl) => setMicLevel(lvl),
        onPcmChunk: (pcmBuffer) => {
          const socket = wsRef.current;
          if (socket && socket.readyState === WebSocket.OPEN && !mutedRef.current) {
            socket.send(
              JSON.stringify({
                type: "audio",
                data: arrayBufferToBase64(pcmBuffer),
              })
            );
          }
        },
        onPlaybackChange: (isPlaying) => {
          if (manualStopRef.current || !wsRef.current) return;
          if (isPlaying) {
            setStatus("speaking");
          } else if (statusRef.current === "speaking") {
            setStatus(mutedRef.current ? "muted" : "listening");
          }
        },
      });
    } catch (err) {
      audio.cleanup();
      audioRef.current = null;
      setError(err?.message || "Failed to initialize microphone.");
      setStatus("error");
      return;
    }

    const wsParams = new URLSearchParams({ expected_file: activeFile });
    if (sessionId) wsParams.set("session_id", sessionId);
    if (activeDocId) wsParams.set("expected_doc_id", activeDocId);
    const wsUrl = `${toWsBaseUrl(apiUrl)}/ws/voice?${wsParams.toString()}`;
    const ws = new WebSocket(wsUrl);
    wsRef.current = ws;

    ws.onmessage = (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }

      if (msg.type === "ready") {
        setSessionFile(msg.active_file || activeFile);
        setStatus(mutedRef.current ? "muted" : "listening");
        return;
      }

      if (msg.type === "status" && msg.status === "processing") {
        setStatus("processing");
        return;
      }

      if (msg.type === "sources" && Array.isArray(msg.sources)) {
        pendingSourcesRef.current = msg.sources;
        return;
      }

      if (msg.type === "input_transcript") {
        setTranscript((prev) =>
          mergeTranscriptTurn(prev, "user", msg.text, msg.finished)
        );
        return;
      }

      if (msg.type === "output_transcript") {
        const sources = pendingSourcesRef.current;
        pendingSourcesRef.current = [];
        setTranscript((prev) => {
          // Finalize any open user turn before starting assistant turn
          const finalizedPrev = prev.map((item, idx) =>
            idx === prev.length - 1 && item.role === "user" && !item.finalized
              ? { ...item, finalized: true }
              : item
          );
          return mergeTranscriptTurn(
            finalizedPrev,
            "assistant",
            msg.text,
            msg.finished,
            sources
          );
        });
        return;
      }

      if (msg.type === "audio" && msg.data) {
        if (pendingSourcesRef.current.length > 0) {
          const sources = pendingSourcesRef.current;
          pendingSourcesRef.current = [];
          setTranscript((prev) =>
            mergeTranscriptTurn(prev, "assistant", "", false, sources)
          );
        }
        setStatus("speaking");
        audio.enqueuePlayback(msg.data, msg.sampleRate || 24000).catch(() => {
          setError("Audio playback failed in this browser.");
        });
        return;
      }

      if (msg.type === "interrupted") {
        audio.interruptPlayback();
        setTranscript((prev) =>
          prev.map((item, idx) =>
            idx === prev.length - 1 && !item.finalized
              ? { ...item, finalized: true }
              : item
          )
        );
        setStatus(mutedRef.current ? "muted" : "listening");
        return;
      }

      if (msg.type === "turn_complete") {
        setTranscript((prev) =>
          prev.map((item, idx) =>
            idx === prev.length - 1 && !item.finalized
              ? { ...item, finalized: true }
              : item
          )
        );
        if (audio.activeSources.size === 0) {
          setStatus(mutedRef.current ? "muted" : "listening");
        }
        return;
      }

      if (msg.type === "error") {
        setError(msg.message || "Voice Assistant encountered an error.");
        manualStopRef.current = true;
        teardownResources();
        setStatus("error");
      }
    };

    ws.onerror = () => {
      if (manualStopRef.current) return;
      setError("WebSocket connection failed. Check that the backend is running.");
      teardownResources();
      setStatus("error");
    };

    ws.onclose = () => {
      const wasManual = manualStopRef.current;
      const currentStatus = statusRef.current;
      teardownResources();
      if (!wasManual && currentStatus !== "error") {
        setStatus("disconnected");
      }
    };
  }, [activeDocId, activeFile, apiUrl, backendOnline, sessionId, teardownResources]);

  const toggleMute = useCallback(() => {
    const audio = audioRef.current;
    const ws = wsRef.current;
    if (!audio || !ws || ws.readyState !== WebSocket.OPEN) return;

    const nextMuted = !mutedRef.current;
    mutedRef.current = nextMuted;
    setMuted(nextMuted);
    audio.setMuted(nextMuted);

    if (nextMuted) {
      setMicLevel(0);
      try {
        ws.send(JSON.stringify({ type: "audio_stream_end" }));
      } catch {
        // Ignore send errors
      }
      if (statusRef.current !== "speaking") {
        setStatus("muted");
      }
    } else if (statusRef.current !== "speaking") {
      setStatus("listening");
    }
  }, []);

  const clearTranscript = useCallback(() => {
    setTranscript([]);
  }, []);

  return {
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
  };
}
