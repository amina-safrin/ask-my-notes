// AudioWorkletProcessor that captures microphone audio and resamples to 16 kHz 16-bit PCM.
class PcmCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.targetSampleRate = 16000;
    this.chunkSamples = 1600; // 100 ms at 16 kHz
    this.buffer = new Int16Array(this.chunkSamples);
    this.offset = 0;
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || input.length === 0) return true;

    const channel = input[0];
    if (!channel || channel.length === 0) return true;

    const sourceRate = sampleRate;
    const ratio = sourceRate / this.targetSampleRate;
    const outLength = Math.max(1, Math.floor(channel.length / ratio));

    let sumSquares = 0;
    for (let i = 0; i < outLength; i += 1) {
      const srcIndex = i * ratio;
      const idx0 = Math.floor(srcIndex);
      const idx1 = Math.min(idx0 + 1, channel.length - 1);
      const frac = srcIndex - idx0;
      const sample = channel[idx0] + (channel[idx1] - channel[idx0]) * frac;
      const clamped = Math.max(-1, Math.min(1, sample));
      sumSquares += clamped * clamped;

      this.buffer[this.offset] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
      this.offset += 1;

      if (this.offset >= this.chunkSamples) {
        const chunkCopy = this.buffer.slice(0);
        const rms = Math.sqrt(sumSquares / Math.max(1, i + 1));
        this.port.postMessage(
          { pcm: chunkCopy.buffer, level: Math.min(1, rms * 4.5) },
          [chunkCopy.buffer]
        );
        this.offset = 0;
      }
    }

    return true;
  }
}

registerProcessor("pcm-capture-processor", PcmCaptureProcessor);
