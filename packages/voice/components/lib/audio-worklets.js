/**
 * Shared browser AudioWorklet processors + pipeline for Umwelten voice panels.
 * Served at `/api/voice/audio-worklets.js` with zero third-party dependencies.
 */

export const CAPTURE_WORKLET_JS = `
class Pcm16CaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / 16000;
    this.acc = [];
  }
  process(inputs) {
    const input = inputs[0]?.[0];
    if (!input) return true;
    let sumSq = 0;
    for (let i = 0; i < input.length; i++) {
      sumSq += input[i] * input[i];
      this.acc.push(input[i]);
    }
    const rms = Math.sqrt(sumSq / input.length);
    const outCount = Math.floor(this.acc.length / this.ratio);
    if (outCount >= 320) {
      const pcm = new Int16Array(outCount);
      for (let i = 0; i < outCount; i++) {
        const src = Math.min(this.acc.length - 1, Math.floor(i * this.ratio));
        const s = Math.max(-1, Math.min(1, this.acc[src]));
        pcm[i] = s < 0 ? s * 32768 : s * 32767;
      }
      this.acc.splice(0, Math.floor(outCount * this.ratio));
      this.port.postMessage({ pcm: pcm.buffer, rms }, [pcm.buffer]);
    } else {
      this.port.postMessage({ rms });
    }
    return true;
  }
}
registerProcessor("pcm16-capture", Pcm16CaptureProcessor);
`;

export const PLAYBACK_WORKLET_JS = `
class Pcm24PlaybackProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.queue = [];
    this.offset = 0;
    this.ratio = 24000 / sampleRate;
    this.playing = false;
    this.port.onmessage = (e) => {
      if (e.data?.type === "flush") {
        this.queue = [];
        this.offset = 0;
        if (this.playing) {
          this.playing = false;
          this.port.postMessage({ type: "playing", active: false });
        }
      } else if (e.data?.type === "pcm" && e.data.buffer) {
        this.queue.push(new Int16Array(e.data.buffer));
        if (!this.playing) {
          this.playing = true;
          this.port.postMessage({ type: "playing", active: true });
        }
      }
    };
  }
  process(_inputs, outputs) {
    const out = outputs[0]?.[0];
    if (!out) return true;
    for (let i = 0; i < out.length; i++) {
      if (this.queue.length === 0) {
        out[i] = 0;
        continue;
      }
      const cur = this.queue[0];
      const idx = Math.floor(this.offset);
      out[i] = idx < cur.length ? cur[idx] / 32768 : 0;
      this.offset += this.ratio;
      while (this.queue.length > 0 && Math.floor(this.offset) >= this.queue[0].length) {
        this.offset -= this.queue[0].length;
        this.queue.shift();
      }
    }
    if (this.playing && this.queue.length === 0) {
      this.playing = false;
      this.port.postMessage({ type: "playing", active: false });
    }
    return true;
  }
}
registerProcessor("pcm24-playback", Pcm24PlaybackProcessor);
`;

export function createVoiceAudioPipeline(options = {}) {
  const { onPcm16, onRms, onPlayingChange } = options;

  let audioCtx = null;
  let micStream = null;
  let micSource = null;
  let captureNode = null;
  let silentGain = null;
  let playbackNode = null;
  let playing = false;

  async function ensureAudio() {
    if (!audioCtx) {
      audioCtx = new AudioContext();
      const capUrl = URL.createObjectURL(
        new Blob([CAPTURE_WORKLET_JS], { type: "application/javascript" }),
      );
      const playUrl = URL.createObjectURL(
        new Blob([PLAYBACK_WORKLET_JS], { type: "application/javascript" }),
      );
      await audioCtx.audioWorklet.addModule(capUrl);
      await audioCtx.audioWorklet.addModule(playUrl);
      URL.revokeObjectURL(capUrl);
      URL.revokeObjectURL(playUrl);
      playbackNode = new AudioWorkletNode(audioCtx, "pcm24-playback");
      playbackNode.port.onmessage = (e) => {
        if (e.data?.type === "playing") {
          const next = Boolean(e.data.active);
          if (next !== playing) {
            playing = next;
            onPlayingChange?.(playing);
          }
        }
      };
      playbackNode.connect(audioCtx.destination);
    }
    if (audioCtx.state === "suspended") {
      await audioCtx.resume();
    }
    return audioCtx;
  }

  async function startMic() {
    if (micStream) return;
    await ensureAudio();
    micStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        channelCount: 1,
      },
    });
    micSource = audioCtx.createMediaStreamSource(micStream);
    captureNode = new AudioWorkletNode(audioCtx, "pcm16-capture");
    // Connect captureNode through a zero-gain sink so Safari/Chrome keep AudioWorklet active.
    silentGain = audioCtx.createGain();
    silentGain.gain.value = 0;
    captureNode.port.onmessage = (e) => {
      const rms = typeof e.data?.rms === "number" ? e.data.rms : 0;
      onRms?.(rms);
      if (e.data?.pcm) {
        onPcm16?.(e.data.pcm, rms);
      }
    };
    micSource.connect(captureNode);
    captureNode.connect(silentGain);
    silentGain.connect(audioCtx.destination);
  }

  function stopMic() {
    if (!micStream) return;
    micStream.getTracks().forEach((t) => t.stop());
    micStream = null;
    micSource?.disconnect();
    micSource = null;
    captureNode?.disconnect();
    captureNode = null;
    silentGain?.disconnect();
    silentGain = null;
  }

  async function playPcm24(buffer) {
    await ensureAudio();
    playbackNode?.port.postMessage({ type: "pcm", buffer }, [buffer]);
  }

  function flushPlayback() {
    playing = false;
    playbackNode?.port.postMessage({ type: "flush" });
  }

  function close() {
    stopMic();
    if (audioCtx) {
      void audioCtx.close().catch(() => {});
      audioCtx = null;
    }
    playbackNode = null;
  }

  return {
    ensureAudio,
    startMic,
    stopMic,
    isMicActive: () => Boolean(micStream),
    isPlaying: () => playing,
    playPcm24,
    flushPlayback,
    close,
  };
}
