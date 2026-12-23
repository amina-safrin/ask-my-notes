// Browser Web Audio API service for 16 kHz PCM capture and 24 kHz PCM playback.

export function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function mapMicrophoneError(err) {
  const name = err?.name || "";
  if (name === "NotAllowedError" || name === "PermissionDeniedError") {
    return "Microphone permission was denied. Please allow microphone access in your browser settings and try again.";
  }
  if (name === "NotFoundError" || name === "DevicesNotFoundError") {
    return "No microphone was found on this device. Connect a microphone and retry.";
  }
  if (name === "NotReadableError" || name === "TrackStartError") {
    return "Your microphone is busy in another application. Close other apps using it and retry.";
  }
  if (name === "SecurityError") {
    return "Microphone access requires a secure context (localhost or HTTPS).";
  }
  return err?.message || "Unable to access your microphone.";
}

export class LiveAudioService {
  constructor() {
    this.mediaStream = null;
    this.captureContext = null;
    this.sourceNode = null;
    this.workletNode = null;
    this.silentGain = null;

    this.playbackContext = null;
    this.activeSources = new Set();
    this.nextPlayTime = 0;
    this.muted = false;
    this.onPlaybackChange = null;
  }

  async startCapture({ onPcmChunk, onMicLevel, onPlaybackChange }) {
    this.onPlaybackChange = onPlaybackChange || null;

    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("This browser does not support microphone audio capture.");
    }

    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1,
        },
      });
    } catch (err) {
      throw new Error(mapMicrophoneError(err));
    }

    this.mediaStream = stream;

    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) {
      this.cleanup();
      throw new Error("Web Audio API is not supported in this browser.");
    }

    this.captureContext = new AudioCtx();
    if (this.captureContext.state === "suspended") {
      await this.captureContext.resume();
    }

    if (!this.captureContext.audioWorklet) {
      this.cleanup();
      throw new Error("AudioWorklet is not supported in this browser.");
    }

    await this.captureContext.audioWorklet.addModule("/pcm-capture-processor.js");

    this.sourceNode = this.captureContext.createMediaStreamSource(stream);
    this.workletNode = new AudioWorkletNode(this.captureContext, "pcm-capture-processor");
    this.silentGain = this.captureContext.createGain();
    this.silentGain.gain.value = 0;

    this.workletNode.port.onmessage = (event) => {
      if (this.muted) {
        onMicLevel?.(0);
        return;
      }
      const { pcm, level } = event.data || {};
      onMicLevel?.(level ?? 0);
      if (pcm && onPcmChunk) {
        onPcmChunk(pcm);
      }
    };

    this.sourceNode.connect(this.workletNode);
    this.workletNode.connect(this.silentGain);
    this.silentGain.connect(this.captureContext.destination);

    this.playbackContext = new AudioCtx({ sampleRate: 24000 });
    if (this.playbackContext.state === "suspended") {
      await this.playbackContext.resume();
    }
    this.nextPlayTime = this.playbackContext.currentTime;
  }

  setMuted(muted) {
    this.muted = Boolean(muted);
    if (this.mediaStream) {
      for (const track of this.mediaStream.getAudioTracks()) {
        track.enabled = !this.muted;
      }
    }
  }

  async enqueuePlayback(base64Pcm, sampleRate = 24000) {
    if (!this.playbackContext || this.playbackContext.state === "closed") {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      this.playbackContext = new AudioCtx({ sampleRate });
      this.nextPlayTime = this.playbackContext.currentTime;
    }

    if (this.playbackContext.state === "suspended") {
      await this.playbackContext.resume();
    }

    const binary = atob(base64Pcm);
    const len = binary.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }

    const int16 = new Int16Array(bytes.buffer);
    if (int16.length === 0) return;

    const float32 = new Float32Array(int16.length);
    for (let i = 0; i < int16.length; i += 1) {
      float32[i] = int16[i] / 0x8000;
    }

    const audioBuffer = this.playbackContext.createBuffer(1, float32.length, sampleRate);
    audioBuffer.copyToChannel(float32, 0);

    const source = this.playbackContext.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(this.playbackContext.destination);

    const now = this.playbackContext.currentTime;
    if (this.nextPlayTime < now + 0.02) {
      this.nextPlayTime = now + 0.02;
    }

    const startTime = this.nextPlayTime;
    this.nextPlayTime = startTime + audioBuffer.duration;

    const wasEmpty = this.activeSources.size === 0;
    this.activeSources.add(source);
    if (wasEmpty) {
      this.onPlaybackChange?.(true);
    }

    source.onended = () => {
      this.activeSources.delete(source);
      if (this.activeSources.size === 0) {
        this.onPlaybackChange?.(false);
      }
    };

    source.start(startTime);
  }

  interruptPlayback() {
    for (const source of this.activeSources) {
      try {
        source.onended = null;
        source.stop();
        source.disconnect();
      } catch {
        // Ignore already-stopped sources
      }
    }
    this.activeSources.clear();
    if (this.playbackContext && this.playbackContext.state !== "closed") {
      this.nextPlayTime = this.playbackContext.currentTime;
    } else {
      this.nextPlayTime = 0;
    }
    this.onPlaybackChange?.(false);
  }

  cleanup() {
    this.interruptPlayback();

    try {
      this.workletNode?.port?.close?.();
      this.workletNode?.disconnect();
    } catch {
      // Ignore cleanup errors
    }
    try {
      this.sourceNode?.disconnect();
    } catch {
      // Ignore cleanup errors
    }
    try {
      this.silentGain?.disconnect();
    } catch {
      // Ignore cleanup errors
    }

    if (this.mediaStream) {
      for (const track of this.mediaStream.getTracks()) {
        try {
          track.stop();
        } catch {
          // Ignore track stop errors
        }
      }
    }

    if (this.captureContext && this.captureContext.state !== "closed") {
      this.captureContext.close().catch(() => {});
    }
    if (this.playbackContext && this.playbackContext.state !== "closed") {
      this.playbackContext.close().catch(() => {});
    }

    this.mediaStream = null;
    this.captureContext = null;
    this.sourceNode = null;
    this.workletNode = null;
    this.silentGain = null;
    this.playbackContext = null;
    this.muted = false;
  }
}
