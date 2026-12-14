/**
 * Browser-side multimodal chat attachments helper & UI controller.
 *
 * Served unbundled as `./substrate/attachments.js` (zero dependencies, pure DOM):
 *   - Drag-and-drop overlay (`image/*`, `audio/*`, `video/*`)
 *   - Clipboard paste (`Cmd+V` / `Ctrl+V` screenshots & copied media)
 *   - Multi-file upload picker (`📎`)
 *   - Live Voice Note attachment recorder (`🎤`, with Safari `audio/mp4` & Chrome `audio/webm`)
 *   - Live Camera Video Clip recorder (`🎥`, inline viewfinder + Safari `video/mp4` & Chrome `video/webm`)
 *   - Client-side video keyframe extraction (`<video>` + `<canvas>`) & image rasterization/downscaling
 *   - 16 kHz mono PCM WAV encoding + best-effort Speech-to-Text auto-transcription
 *   - Rich inline `<img>` (with lightbox dialog), `<audio controls>`, and `<video controls>` bubble rendering
 */

export type BrowserAttachmentKind = "image" | "audio" | "video" | "file";

export interface AttachmentPreviewFramePayload {
  mimeType: string;
  dataBase64: string;
  timestampSec?: number;
}

export interface AttachmentWirePayload {
  name: string;
  mimeType: string;
  dataBase64: string;
  transcript?: string;
  durationSec?: number;
  previewFrames?: AttachmentPreviewFramePayload[];
}

export interface RenderedAttachmentMeta {
  id?: string;
  kind?: BrowserAttachmentKind;
  name?: string;
  mimeType?: string;
  sizeBytes?: number;
  url: string;
  durationSec?: number;
  transcript?: string;
}

export interface PendingAttachmentEntry {
  localId: string;
  kind: BrowserAttachmentKind;
  name: string;
  mimeType: string;
  sizeBytes: number;
  objectUrl: string;
  posterDataUrl?: string;
  status: "processing" | "ready" | "error";
  statusNote?: string;
  payload?: AttachmentWirePayload;
}

export interface ChatAttachmentControllerOptions {
  /** Element receiving drag-and-drop events (e.g. chat card). */
  dropTarget: HTMLElement;
  /** Text input or textarea for clipboard image/media paste & focus return. */
  textInput: HTMLInputElement | HTMLTextAreaElement;
  /** Optional Speech-to-Text endpoint URL (e.g. `apiUrl("/api/audio/transcribe")`). */
  transcribeUrl?: string;
  /** Compact button sizing (`sm` for side-rail chat). */
  compact?: boolean;
  /** Notified whenever pending items or recording state changes. */
  onChange?: () => void;
  /** Error sink for validation/permission messages. */
  onError?: (message: string) => void;
}

export interface ChatAttachmentController {
  /** Pending attachment preview strip + inline camera recorder drawer (place above composer form). */
  readonly trayEl: HTMLElement;
  /** `📎` File picker trigger button (`image/*,audio/*,video/*`). */
  readonly attachBtn: HTMLButtonElement;
  /** `🎤` Record & attach playable voice note button. */
  readonly voiceBtn: HTMLButtonElement;
  /** `🎥` Record & attach live camera video clip button. */
  readonly videoBtn: HTMLButtonElement;
  /** Programmatically queue File/Blob items. */
  addFiles(files: ArrayLike<File | Blob> | Iterable<File | Blob>): Promise<void>;
  /** True when at least one attachment is ready to send. */
  hasReadyAttachments(): boolean;
  /** True while encoding keyframes/transcribing or actively recording media. */
  isBusy(): boolean;
  /** Drain ready attachments (`payload` + temporary preview `RenderedAttachmentMeta` for optimistic bubbles). */
  consumeReady(): {
    payloads: AttachmentWirePayload[];
    optimisticViews: RenderedAttachmentMeta[];
  };
  /** Clear all pending attachments and stop any active recorder. */
  clear(): void;
  /** Dispose event listeners, media tracks, and object URLs (except optimistic URLs handed off). */
  dispose(): void;
}

const MAX_CLIENT_FILE_BYTES = 32 * 1024 * 1024;
const MAX_PENDING_ITEMS = 8;

const STYLE_ID = "umw-chat-attachments-style";

const ATTACHMENTS_CSS = `
.umw-att-drop-host {
  position: relative;
}
.umw-att-drop-overlay {
  position: absolute;
  inset: 4px;
  z-index: 30;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  border: 2px dashed var(--action, var(--ink));
  border-radius: var(--r-lg, 8px);
  background: color-mix(in srgb, var(--surface, #fff) 88%, transparent);
  backdrop-filter: blur(3px);
  color: var(--ink);
  font-weight: 600;
  font-size: 13.5px;
  pointer-events: none;
}
.umw-att-drop-overlay[hidden] {
  display: none !important;
}
.umw-att-drop-sub {
  font-size: 11.5px;
  font-weight: 400;
  color: var(--ink-2);
  font-family: var(--font-mono, monospace);
}
.umw-att-tray {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.umw-att-tray[hidden] {
  display: none !important;
}
.umw-att-strip {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  padding: 6px 8px;
  border: 1px solid var(--border);
  border-radius: var(--r-md, 6px);
  background: var(--bg-subtle, var(--surface));
}
.umw-att-strip[hidden] {
  display: none !important;
}
.umw-att-chip {
  position: relative;
  display: flex;
  align-items: center;
  gap: 8px;
  max-width: 260px;
  padding: 5px 26px 5px 6px;
  border: 1px solid var(--border-strong, var(--border));
  border-radius: var(--r-sm, 5px);
  background: var(--surface);
  color: var(--ink);
  font-size: 11.5px;
}
.umw-att-thumb {
  width: 40px;
  height: 40px;
  flex-shrink: 0;
  border-radius: 4px;
  object-fit: cover;
  border: 1px solid var(--border);
  background: var(--bg-subtle, #111);
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 16px;
}
.umw-att-info {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.umw-att-name {
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.umw-att-meta {
  font-family: var(--font-mono, monospace);
  font-size: 10px;
  color: var(--ink-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.umw-att-remove {
  position: absolute;
  top: 3px;
  right: 3px;
  width: 18px;
  height: 18px;
  padding: 0;
  line-height: 16px;
  text-align: center;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--surface);
  color: var(--ink-2);
  font-size: 12px;
  cursor: pointer;
}
.umw-att-remove:hover {
  color: var(--danger, #e5534b);
  border-color: var(--danger, #e5534b);
}
.umw-att-cam-drawer {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px;
  border: 1px solid var(--border-strong, var(--border));
  border-radius: var(--r-md, 6px);
  background: var(--surface);
}
.umw-att-cam-drawer[hidden] {
  display: none !important;
}
.umw-att-cam-preview {
  width: 100%;
  max-height: 220px;
  border-radius: var(--r-sm, 5px);
  background: #0b0c0f;
  object-fit: cover;
}
.umw-att-cam-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.umw-att-btn-icon {
  flex-shrink: 0;
  font-family: var(--font-mono, monospace);
}
.umw-msg-media {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-bottom: 6px;
}
.umw-msg-media:last-child {
  margin-bottom: 0;
}
.umw-msg-images {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.umw-msg-img-btn {
  padding: 0;
  border: 1px solid rgba(128, 128, 128, 0.32);
  border-radius: var(--r-md, 6px);
  overflow: hidden;
  background: rgba(0, 0, 0, 0.06);
  cursor: zoom-in;
  max-width: min(320px, 100%);
  display: block;
}
.umw-msg-img-btn img {
  display: block;
  max-width: min(320px, 100%);
  max-height: 240px;
  width: auto;
  height: auto;
  object-fit: contain;
}
.umw-msg-av-card {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 7px 9px;
  border-radius: var(--r-md, 6px);
  border: 1px solid rgba(128, 128, 128, 0.32);
  background: rgba(127, 127, 127, 0.1);
  max-width: min(380px, 100%);
}
.umw-msg-av-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-family: var(--font-mono, monospace);
  font-size: 10.5px;
  opacity: 0.88;
}
.umw-msg-av-name {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  font-weight: 600;
}
.umw-msg-av-card audio {
  width: min(320px, 100%);
  height: 34px;
}
.umw-msg-av-card video {
  width: 100%;
  max-height: 260px;
  border-radius: var(--r-sm, 4px);
  background: #090a0d;
}
.umw-msg-transcript {
  font-size: 11.5px;
  line-height: 1.4;
  opacity: 0.86;
  font-style: italic;
}
dialog.umw-att-lightbox {
  max-width: 94vw;
  max-height: 92vh;
  margin: auto;
  padding: 10px;
  border: 1px solid var(--border-strong, #333);
  border-radius: var(--r-md, 8px);
  background: var(--surface, #14161a);
  color: var(--ink, #fff);
}
dialog.umw-att-lightbox::backdrop {
  background: rgba(10, 12, 16, 0.8);
}
.umw-att-lightbox-img {
  display: block;
  max-width: 90vw;
  max-height: 82vh;
  object-fit: contain;
  border-radius: 4px;
}
.umw-att-lightbox-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 8px;
  font-size: 12px;
  font-family: var(--font-mono, monospace);
}
`;

export function ensureAttachmentStyles(): void {
  if (typeof document === "undefined") return;
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = ATTACHMENTS_CSS;
  document.head.append(style);
}

export function classifyMime(mimeType: string, name = ""): BrowserAttachmentKind {
  const m = (mimeType || "").toLowerCase().split(";")[0]!.trim();
  if (m.startsWith("image/")) return "image";
  if (m.startsWith("audio/")) return "audio";
  if (m.startsWith("video/")) return "video";
  const lower = name.toLowerCase();
  if (/\.(png|jpe?g|webp|gif|svg|bmp|avif)$/.test(lower)) return "image";
  if (/\.(wav|mp3|m4a|aac|ogg|flac|weba)$/.test(lower)) return "audio";
  if (/\.(mp4|webm|mov|m4v|ogv)$/.test(lower)) return "video";
  return "file";
}

function inferMimeFromFilename(name: string, fallback = "application/octet-stream"): string {
  const lower = name.toLowerCase();
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".gif")) return "image/gif";
  if (lower.endsWith(".svg")) return "image/svg+xml";
  if (lower.endsWith(".bmp")) return "image/bmp";
  if (lower.endsWith(".avif")) return "image/avif";
  if (lower.endsWith(".wav")) return "audio/wav";
  if (lower.endsWith(".mp3")) return "audio/mpeg";
  if (lower.endsWith(".m4a")) return "audio/mp4";
  if (lower.endsWith(".aac")) return "audio/aac";
  if (lower.endsWith(".ogg")) return "audio/ogg";
  if (lower.endsWith(".flac")) return "audio/flac";
  if (lower.endsWith(".weba")) return "audio/webm";
  if (lower.endsWith(".mp4") || lower.endsWith(".m4v")) return "video/mp4";
  if (lower.endsWith(".webm")) return "video/webm";
  if (lower.endsWith(".mov")) return "video/quicktime";
  if (lower.endsWith(".ogv")) return "video/ogg";
  return fallback;
}

export function formatBytes(bytes?: number): string {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatSeconds(sec?: number): string {
  if (typeof sec !== "number" || !Number.isFinite(sec) || sec <= 0) return "";
  const total = Math.max(1, Math.round(sec));
  const m = Math.floor(total / 60);
  const s = String(total % 60).padStart(2, "0");
  return `${m}:${s}`;
}

export function uint8ToBase64(bytes: Uint8Array): string {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

export async function blobToBase64(blob: Blob): Promise<string> {
  const buf = await blob.arrayBuffer();
  return uint8ToBase64(new Uint8Array(buf));
}

/**
 * Decode an audio/video blob's audio track and resample to 16 kHz mono 16-bit PCM WAV base64.
 */
export async function blobTo16kMonoWavBase64(
  blob: Blob,
  maxSeconds = 120,
): Promise<{ wavBase64: string; durationSec: number }> {
  const arrayBuf = await blob.arrayBuffer();
  const AudioCtx: typeof AudioContext =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const decodeCtx = new AudioCtx();
  let decoded: AudioBuffer;
  try {
    decoded = await decodeCtx.decodeAudioData(arrayBuf.slice(0));
  } finally {
    await decodeCtx.close().catch(() => {});
  }
  const fullDuration = decoded.duration;
  const cappedDuration = Math.min(fullDuration, maxSeconds);
  const targetRate = 16000;
  const frameCount = Math.max(1, Math.ceil(cappedDuration * targetRate));
  const offline = new OfflineAudioContext(1, frameCount, targetRate);
  const src = offline.createBufferSource();
  src.buffer = decoded;
  src.connect(offline.destination);
  src.start(0, 0, cappedDuration);
  const rendered = await offline.startRendering();
  const samples = rendered.getChannelData(0);

  const wavBuf = new ArrayBuffer(44 + samples.length * 2);
  const dv = new DataView(wavBuf);
  const writeAscii = (off: number, str: string) => {
    for (let i = 0; i < str.length; i++) dv.setUint8(off + i, str.charCodeAt(i));
  };
  writeAscii(0, "RIFF");
  dv.setUint32(4, 36 + samples.length * 2, true);
  writeAscii(8, "WAVEfmt ");
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true);
  dv.setUint16(22, 1, true);
  dv.setUint32(24, targetRate, true);
  dv.setUint32(28, targetRate * 2, true);
  dv.setUint16(32, 2, true);
  dv.setUint16(34, 16, true);
  writeAscii(36, "data");
  dv.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]!));
    dv.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return {
    wavBase64: uint8ToBase64(new Uint8Array(wavBuf)),
    durationSec: fullDuration,
  };
}

function pickSupportedRecorderMime(candidates: string[]): string | undefined {
  if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") {
    return undefined;
  }
  for (const c of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(c)) return c;
    } catch {
      // ignore unsupported check
    }
  }
  return undefined;
}

function extensionForRecordedMime(mime: string, kind: "audio" | "video"): string {
  const lower = mime.toLowerCase();
  if (lower.includes("mp4") || lower.includes("aac")) return kind === "audio" ? ".m4a" : ".mp4";
  if (lower.includes("ogg")) return ".ogg";
  if (lower.includes("wav")) return ".wav";
  return ".webm";
}

async function maybeRasterizeOrDownscaleImage(
  blob: Blob,
  mimeType: string,
  objectUrl: string,
): Promise<AttachmentPreviewFramePayload | undefined> {
  const needsRasterForVision =
    !["image/png", "image/jpeg", "image/webp", "image/gif"].includes(mimeType) ||
    blob.size > 3.5 * 1024 * 1024;
  if (!needsRasterForVision) return undefined;

  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const maxDim = 1600;
        const w = img.naturalWidth || 800;
        const h = img.naturalHeight || 600;
        const scale = Math.min(1, maxDim / Math.max(w, h));
        const cw = Math.max(1, Math.round(w * scale));
        const ch = Math.max(1, Math.round(h * scale));
        const canvas = document.createElement("canvas");
        canvas.width = cw;
        canvas.height = ch;
        const ctx2d = canvas.getContext("2d");
        if (!ctx2d) {
          resolve(undefined);
          return;
        }
        ctx2d.drawImage(img, 0, 0, cw, ch);
        const outMime = mimeType === "image/svg+xml" || mimeType === "image/png" ? "image/png" : "image/jpeg";
        const dataUrl = canvas.toDataURL(outMime, 0.85);
        const comma = dataUrl.indexOf(",");
        resolve(
          comma > 0
            ? { mimeType: outMime, dataBase64: dataUrl.slice(comma + 1) }
            : undefined,
        );
      } catch {
        resolve(undefined);
      }
    };
    img.onerror = () => resolve(undefined);
    img.src = objectUrl;
  });
}

async function extractVideoFramesAndDuration(
  objectUrl: string,
): Promise<{
  durationSec?: number;
  frames: AttachmentPreviewFramePayload[];
  posterDataUrl?: string;
}> {
  return new Promise((resolve) => {
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    let settled = false;
    const finish = (res: {
      durationSec?: number;
      frames: AttachmentPreviewFramePayload[];
      posterDataUrl?: string;
    }) => {
      if (settled) return;
      settled = true;
      video.removeAttribute("src");
      video.load();
      resolve(res);
    };

    const timeout = setTimeout(() => finish({ frames: [] }), 8000);

    video.onerror = () => {
      clearTimeout(timeout);
      finish({ frames: [] });
    };

    video.onloadedmetadata = async () => {
      try {
        const rawDur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : undefined;
        const ratios = !rawDur || rawDur < 1.5 ? [0.2] : [0.1, 0.36, 0.63, 0.9];
        const timestamps = rawDur
          ? ratios.map((r) => Math.min(Math.max(0.05, rawDur * r), Math.max(0.05, rawDur - 0.05)))
          : [0];

        const frames: AttachmentPreviewFramePayload[] = [];
        let posterDataUrl: string | undefined;

        const seekTo = (t: number) =>
          new Promise<boolean>((resSeek) => {
            const onSeeked = () => {
              video.removeEventListener("seeked", onSeeked);
              resSeek(true);
            };
            video.addEventListener("seeked", onSeeked, { once: true });
            try {
              video.currentTime = t;
            } catch {
              video.removeEventListener("seeked", onSeeked);
              resSeek(false);
            }
            setTimeout(() => {
              video.removeEventListener("seeked", onSeeked);
              resSeek(false);
            }, 1800);
          });

        for (const ts of timestamps) {
          const ok = await seekTo(ts);
          if (!ok && frames.length > 0) continue;
          const vw = video.videoWidth || 640;
          const vh = video.videoHeight || 360;
          const maxDim = 1024;
          const scale = Math.min(1, maxDim / Math.max(vw, vh));
          const cw = Math.max(1, Math.round(vw * scale));
          const ch = Math.max(1, Math.round(vh * scale));
          const canvas = document.createElement("canvas");
          canvas.width = cw;
          canvas.height = ch;
          const ctx2d = canvas.getContext("2d");
          if (!ctx2d) continue;
          ctx2d.drawImage(video, 0, 0, cw, ch);
          const dataUrl = canvas.toDataURL("image/jpeg", 0.82);
          if (!posterDataUrl) posterDataUrl = dataUrl;
          const comma = dataUrl.indexOf(",");
          if (comma > 0) {
            frames.push({
              mimeType: "image/jpeg",
              dataBase64: dataUrl.slice(comma + 1),
              timestampSec: Number(ts.toFixed(2)),
            });
          }
        }
        clearTimeout(timeout);
        finish({ durationSec: rawDur, frames, posterDataUrl });
      } catch {
        clearTimeout(timeout);
        finish({ frames: [] });
      }
    };

    video.src = objectUrl;
  });
}

async function tryTranscribeBlob(
  blob: Blob,
  transcribeUrl?: string,
): Promise<{ transcript?: string; durationSec?: number }> {
  let wavBase64: string;
  let durationSec: number;
  try {
    const decoded = await blobTo16kMonoWavBase64(blob, 90);
    wavBase64 = decoded.wavBase64;
    durationSec = decoded.durationSec;
  } catch {
    return {};
  }
  if (!transcribeUrl) return { durationSec };
  try {
    const res = await fetch(transcribeUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ audioBase64: wavBase64, format: "wav" }),
    });
    if (!res.ok) return { durationSec };
    const json = (await res.json().catch(() => ({}))) as { text?: unknown };
    const text = typeof json.text === "string" ? json.text.trim() : "";
    return {
      durationSec,
      ...(text ? { transcript: text } : {}),
    };
  } catch {
    return { durationSec };
  }
}

let sharedLightbox: {
  dialog: HTMLDialogElement;
  open: (src: string, title: string) => void;
} | null = null;

function openAttachmentLightbox(src: string, title: string): void {
  ensureAttachmentStyles();
  if (!sharedLightbox || !sharedLightbox.dialog.isConnected) {
    const dialog = document.createElement("dialog");
    dialog.className = "umw-att-lightbox";
    const bar = document.createElement("div");
    bar.className = "umw-att-lightbox-bar";
    const label = document.createElement("span");
    const actions = document.createElement("div");
    actions.style.cssText = "display:flex;gap:6px;align-items:center;";
    const openLink = document.createElement("a");
    openLink.className = "btn secondary sm";
    openLink.target = "_blank";
    openLink.rel = "noopener noreferrer";
    openLink.textContent = "Open ↗";
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "btn secondary sm";
    closeBtn.textContent = "Close";
    closeBtn.onclick = () => dialog.close();
    actions.append(openLink, closeBtn);
    bar.append(label, actions);
    const img = document.createElement("img");
    img.className = "umw-att-lightbox-img";
    dialog.append(bar, img);
    dialog.addEventListener("click", (e) => {
      if (e.target === dialog) dialog.close();
    });
    document.body.append(dialog);
    sharedLightbox = {
      dialog,
      open(nextSrc, nextTitle) {
        label.textContent = nextTitle;
        openLink.href = nextSrc;
        img.src = nextSrc;
        img.alt = nextTitle;
        if (typeof dialog.showModal === "function") dialog.showModal();
      },
    };
  }
  sharedLightbox.open(src, title);
}

/**
 * Build inline DOM elements (`<img>`, `<audio controls>`, `<video controls>`) for a chat message's attachments.
 * Reuses cached media elements keyed by resolved URL when `mediaCache` is passed so polling never resets playback.
 */
export function renderMessageAttachments(
  attachments: RenderedAttachmentMeta[] | undefined,
  resolveUrl: (rawUrl: string) => string,
  mediaCache?: Map<string, HTMLElement>,
): HTMLElement | null {
  if (!Array.isArray(attachments) || attachments.length === 0) return null;
  ensureAttachmentStyles();

  const wrap = document.createElement("div");
  wrap.className = "umw-msg-media";

  const imageItems = attachments.filter(
    (a) => (a.kind ?? classifyMime(a.mimeType ?? "", a.name ?? "")) === "image",
  );
  const otherItems = attachments.filter(
    (a) => (a.kind ?? classifyMime(a.mimeType ?? "", a.name ?? "")) !== "image",
  );

  if (imageItems.length > 0) {
    const grid = document.createElement("div");
    grid.className = "umw-msg-images";
    for (const att of imageItems) {
      const src = att.url.startsWith("data:") || att.url.startsWith("blob:") ? att.url : resolveUrl(att.url);
      const cacheKey = `img:${src}`;
      let btn = mediaCache?.get(cacheKey) as HTMLButtonElement | undefined;
      if (!btn) {
        btn = document.createElement("button");
        btn.type = "button";
        btn.className = "umw-msg-img-btn";
        btn.title = att.name ? `${att.name} — click to enlarge` : "Attached image — click to enlarge";
        const img = document.createElement("img");
        img.src = src;
        img.alt = att.name || "Attached image";
        img.loading = "lazy";
        btn.append(img);
        btn.onclick = () => openAttachmentLightbox(src, att.name || "Attached image");
        mediaCache?.set(cacheKey, btn);
      }
      grid.append(btn);
    }
    wrap.append(grid);
  }

  for (const att of otherItems) {
    const kind = att.kind ?? classifyMime(att.mimeType ?? "", att.name ?? "");
    const src = att.url.startsWith("data:") || att.url.startsWith("blob:") ? att.url : resolveUrl(att.url);
    const cacheKey = `${kind}:${src}:${att.transcript ?? ""}`;
    let card = mediaCache?.get(cacheKey);
    if (!card) {
      card = document.createElement("div");
      card.className = "umw-msg-av-card";

      const head = document.createElement("div");
      head.className = "umw-msg-av-head";
      const nameSpan = document.createElement("span");
      nameSpan.className = "umw-msg-av-name";
      const icon = kind === "audio" ? "🎤" : kind === "video" ? "🎥" : "📎";
      nameSpan.textContent = `${icon} ${att.name || kind}`;
      const metaSpan = document.createElement("span");
      const metaBits = [formatSeconds(att.durationSec), formatBytes(att.sizeBytes)].filter(Boolean);
      metaSpan.textContent = metaBits.join(" · ");
      head.append(nameSpan, metaSpan);
      card.append(head);

      if (kind === "audio") {
        const audio = document.createElement("audio");
        audio.controls = true;
        audio.preload = "metadata";
        audio.src = src;
        card.append(audio);
      } else if (kind === "video") {
        const video = document.createElement("video");
        video.controls = true;
        video.playsInline = true;
        video.preload = "metadata";
        video.src = src;
        card.append(video);
      } else {
        const link = document.createElement("a");
        link.href = src;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.textContent = `Download ${att.name || "attachment"} ↗`;
        card.append(link);
      }

      if (att.transcript) {
        const tr = document.createElement("div");
        tr.className = "umw-msg-transcript";
        tr.textContent = `“${att.transcript}”`;
        card.append(tr);
      }
      mediaCache?.set(cacheKey, card);
    }
    wrap.append(card);
  }

  return wrap;
}

export function createChatAttachmentController(
  opts: ChatAttachmentControllerOptions,
): ChatAttachmentController {
  ensureAttachmentStyles();
  const btnSize = opts.compact ? " sm" : "";
  const reportError = (msg: string) => opts.onError?.(msg);
  const notifyChange = () => opts.onChange?.();

  let disposed = false;
  let idSeq = 1;
  const pending: PendingAttachmentEntry[] = [];

  opts.dropTarget.classList.add("umw-att-drop-host");
  const dropOverlay = document.createElement("div");
  dropOverlay.className = "umw-att-drop-overlay";
  dropOverlay.hidden = true;
  const dropTitle = document.createElement("div");
  dropTitle.textContent = "Drop images, voice/audio, or video to attach";
  const dropSub = document.createElement("div");
  dropSub.className = "umw-att-drop-sub";
  dropSub.textContent = "PNG · JPG · WebP · GIF · SVG · WAV · MP3 · M4A · WebM · MP4 · MOV";
  dropOverlay.append(dropTitle, dropSub);
  opts.dropTarget.append(dropOverlay);

  const fileInput = document.createElement("input");
  fileInput.type = "file";
  fileInput.multiple = true;
  fileInput.accept = "image/*,audio/*,video/*";
  fileInput.hidden = true;

  const trayEl = document.createElement("div");
  trayEl.className = "umw-att-tray";
  trayEl.hidden = true;

  const camDrawer = document.createElement("div");
  camDrawer.className = "umw-att-cam-drawer";
  camDrawer.hidden = true;
  const camVideo = document.createElement("video");
  camVideo.className = "umw-att-cam-preview";
  camVideo.autoplay = true;
  camVideo.muted = true;
  camVideo.playsInline = true;
  const camBar = document.createElement("div");
  camBar.className = "umw-att-cam-bar";
  const camStatus = document.createElement("span");
  camStatus.className = "note mono";
  camStatus.textContent = "Camera ready";
  const camActions = document.createElement("div");
  camActions.style.cssText = "display:flex;gap:6px;align-items:center;";
  const camRecBtn = document.createElement("button");
  camRecBtn.type = "button";
  camRecBtn.className = "btn primary sm mono";
  camRecBtn.textContent = "● Record Clip";
  const camCancelBtn = document.createElement("button");
  camCancelBtn.type = "button";
  camCancelBtn.className = "btn secondary sm";
  camCancelBtn.textContent = "Cancel";
  camActions.append(camRecBtn, camCancelBtn);
  camBar.append(camStatus, camActions);
  camDrawer.append(camVideo, camBar);

  const stripEl = document.createElement("div");
  stripEl.className = "umw-att-strip";
  stripEl.hidden = true;

  trayEl.append(camDrawer, stripEl, fileInput);

  const attachBtn = document.createElement("button");
  attachBtn.type = "button";
  attachBtn.className = `btn secondary umw-att-btn-icon${btnSize}`;
  attachBtn.textContent = "📎";
  attachBtn.title = "Attach image, audio, or video (or drag & drop / paste)";
  attachBtn.setAttribute("aria-label", "Attach image, audio, or video");

  const voiceBtn = document.createElement("button");
  voiceBtn.type = "button";
  voiceBtn.className = `btn secondary umw-att-btn-icon${btnSize}`;
  voiceBtn.textContent = "🎤";
  voiceBtn.title = "Record and attach playable voice clip";
  voiceBtn.setAttribute("aria-label", "Record voice clip attachment");

  const videoBtn = document.createElement("button");
  videoBtn.type = "button";
  videoBtn.className = `btn secondary umw-att-btn-icon${btnSize}`;
  videoBtn.textContent = "🎥";
  videoBtn.title = "Record and attach camera video clip";
  videoBtn.setAttribute("aria-label", "Record video clip attachment");

  let voiceRecorder: MediaRecorder | null = null;
  let voiceStream: MediaStream | null = null;
  let voiceTimer: ReturnType<typeof setInterval> | null = null;
  let voiceSeconds = 0;

  let camStream: MediaStream | null = null;
  let camRecorder: MediaRecorder | null = null;
  let camTimer: ReturnType<typeof setInterval> | null = null;
  let camSeconds = 0;
  let camOpen = false;

  const stopVoiceCapture = () => {
    if (voiceTimer) {
      clearInterval(voiceTimer);
      voiceTimer = null;
    }
    if (voiceStream) {
      for (const t of voiceStream.getTracks()) t.stop();
      voiceStream = null;
    }
    voiceRecorder = null;
    voiceBtn.className = `btn secondary umw-att-btn-icon${btnSize}`;
    voiceBtn.textContent = "🎤";
    voiceBtn.title = "Record and attach playable voice clip";
  };

  const closeCameraDrawer = () => {
    if (camTimer) {
      clearInterval(camTimer);
      camTimer = null;
    }
    if (camRecorder && camRecorder.state === "recording") {
      camRecorder.onstop = null;
      try {
        camRecorder.stop();
      } catch {
        // ignore
      }
    }
    camRecorder = null;
    if (camStream) {
      for (const t of camStream.getTracks()) t.stop();
      camStream = null;
    }
    camVideo.srcObject = null;
    camOpen = false;
    camDrawer.hidden = true;
    videoBtn.className = `btn secondary umw-att-btn-icon${btnSize}`;
    videoBtn.textContent = "🎥";
    syncTrayVisibility();
    notifyChange();
  };

  function syncTrayVisibility(): void {
    stripEl.hidden = pending.length === 0;
    trayEl.hidden = stripEl.hidden && camDrawer.hidden;
  }

  function renderStrip(): void {
    stripEl.replaceChildren();
    for (const item of pending) {
      const chip = document.createElement("div");
      chip.className = "umw-att-chip";
      chip.dataset.attachmentKind = item.kind;

      if (item.kind === "image") {
        const img = document.createElement("img");
        img.className = "umw-att-thumb";
        img.src = item.objectUrl;
        img.alt = item.name;
        chip.append(img);
      } else if (item.kind === "video" && item.posterDataUrl) {
        const img = document.createElement("img");
        img.className = "umw-att-thumb";
        img.src = item.posterDataUrl;
        img.alt = item.name;
        chip.append(img);
      } else {
        const badge = document.createElement("div");
        badge.className = "umw-att-thumb";
        badge.textContent = item.kind === "audio" ? "🎤" : item.kind === "video" ? "🎥" : "📄";
        chip.append(badge);
      }

      const info = document.createElement("div");
      info.className = "umw-att-info";
      const nameEl = document.createElement("div");
      nameEl.className = "umw-att-name";
      nameEl.textContent = item.name;
      nameEl.title = item.name;

      const metaEl = document.createElement("div");
      metaEl.className = "umw-att-meta";
      const bits = [
        formatBytes(item.sizeBytes),
        item.payload?.durationSec ? formatSeconds(item.payload.durationSec) : "",
        item.status === "processing"
          ? item.statusNote || "Preparing…"
          : item.status === "error"
            ? item.statusNote || "Failed"
            : item.payload?.transcript
              ? "✓ Transcribed"
              : item.kind === "video" && item.payload?.previewFrames?.length
                ? `${item.payload.previewFrames.length} frames`
                : "",
      ].filter(Boolean);
      metaEl.textContent = bits.join(" · ");
      if (item.status === "error") metaEl.style.color = "var(--danger, #e5534b)";

      info.append(nameEl, metaEl);
      chip.append(info);

      const rm = document.createElement("button");
      rm.type = "button";
      rm.className = "umw-att-remove";
      rm.textContent = "×";
      rm.title = `Remove ${item.name}`;
      rm.setAttribute("aria-label", `Remove ${item.name}`);
      rm.onclick = () => {
        const idx = pending.findIndex((p) => p.localId === item.localId);
        if (idx >= 0) {
          URL.revokeObjectURL(pending[idx]!.objectUrl);
          pending.splice(idx, 1);
          renderStrip();
          syncTrayVisibility();
          notifyChange();
        }
      };
      chip.append(rm);
      stripEl.append(chip);
    }
    syncTrayVisibility();
  }

  async function addSingleBlob(blob: File | Blob, fallbackName?: string): Promise<void> {
    if (disposed) return;
    if (pending.length >= MAX_PENDING_ITEMS) {
      reportError(`Maximum ${MAX_PENDING_ITEMS} attachments per message.`);
      return;
    }
    if (blob.size === 0) {
      reportError("Cannot attach an empty (0-byte) file.");
      return;
    }
    if (blob.size > MAX_CLIENT_FILE_BYTES) {
      reportError(
        `File exceeds ${Math.round(MAX_CLIENT_FILE_BYTES / (1024 * 1024))} MB attachment limit.`,
      );
      return;
    }

    const rawName =
      ("name" in blob && typeof blob.name === "string" && blob.name.trim()) ||
      fallbackName ||
      `attachment-${Date.now()}`;
    const rawMime = (blob.type || "").split(";")[0]!.trim() || inferMimeFromFilename(rawName);
    const kind = classifyMime(rawMime, rawName);
    const objectUrl = URL.createObjectURL(blob);

    const entry: PendingAttachmentEntry = {
      localId: `att-local-${idSeq++}`,
      kind,
      name: rawName,
      mimeType: rawMime,
      sizeBytes: blob.size,
      objectUrl,
      status: "processing",
      statusNote:
        kind === "audio"
          ? "Encoding audio…"
          : kind === "video"
            ? "Extracting frames…"
            : "Encoding…",
    };
    pending.push(entry);
    renderStrip();
    notifyChange();

    try {
      const dataBase64 = await blobToBase64(blob);
      let durationSec: number | undefined;
      let transcript: string | undefined;
      let previewFrames: AttachmentPreviewFramePayload[] | undefined;

      if (kind === "image") {
        const raster = await maybeRasterizeOrDownscaleImage(blob, rawMime, objectUrl);
        if (raster) previewFrames = [raster];
      } else if (kind === "audio") {
        entry.statusNote = opts.transcribeUrl ? "Transcribing…" : "Analyzing…";
        renderStrip();
        const audioRes = await tryTranscribeBlob(blob, opts.transcribeUrl);
        durationSec = audioRes.durationSec;
        transcript = audioRes.transcript;
      } else if (kind === "video") {
        const vidRes = await extractVideoFramesAndDuration(objectUrl);
        durationSec = vidRes.durationSec;
        if (vidRes.frames.length > 0) previewFrames = vidRes.frames;
        if (vidRes.posterDataUrl) entry.posterDataUrl = vidRes.posterDataUrl;
        if (!durationSec || durationSec <= 90) {
          entry.statusNote = opts.transcribeUrl ? "Checking audio…" : "Finalizing…";
          renderStrip();
          const audioRes = await tryTranscribeBlob(blob, opts.transcribeUrl);
          if (audioRes.transcript) transcript = audioRes.transcript;
          if (!durationSec && audioRes.durationSec) durationSec = audioRes.durationSec;
        }
      }

      if (disposed) return;
      entry.payload = {
        name: rawName,
        mimeType: rawMime,
        dataBase64,
        ...(durationSec !== undefined ? { durationSec: Number(durationSec.toFixed(2)) } : {}),
        ...(transcript ? { transcript } : {}),
        ...(previewFrames && previewFrames.length > 0 ? { previewFrames } : {}),
      };
      entry.status = "ready";
      entry.statusNote = undefined;
    } catch (err) {
      entry.status = "error";
      entry.statusNote = err instanceof Error ? err.message : "Failed to read file";
      reportError(`Attachment "${rawName}": ${entry.statusNote}`);
    }
    renderStrip();
    notifyChange();
  }

  async function addFiles(files: ArrayLike<File | Blob> | Iterable<File | Blob>): Promise<void> {
    reportError("");
    const list = Array.from(files);
    await Promise.all(list.map((f) => addSingleBlob(f)));
  }

  attachBtn.onclick = () => {
    fileInput.value = "";
    fileInput.click();
  };

  fileInput.onchange = () => {
    if (fileInput.files && fileInput.files.length > 0) {
      void addFiles(fileInput.files);
    }
  };

  // Live Voice Note Attachment (`🎤`)
  voiceBtn.onclick = async () => {
    if (voiceRecorder && voiceRecorder.state === "recording") {
      voiceRecorder.stop();
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      reportError("Microphone capture requires HTTPS or localhost.");
      return;
    }
    reportError("");
    try {
      voiceStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const chosenMime = pickSupportedRecorderMime([
        "audio/webm;codecs=opus",
        "audio/webm",
        "audio/mp4",
        "audio/ogg",
      ]);
      const chunks: BlobPart[] = [];
      const recorder = chosenMime
        ? new MediaRecorder(voiceStream, { mimeType: chosenMime })
        : new MediaRecorder(voiceStream);
      voiceRecorder = recorder;
      voiceSeconds = 0;
      voiceBtn.className = `btn danger umw-att-btn-icon${btnSize}`;
      voiceBtn.textContent = "⏹ 0:00";
      voiceBtn.title = "Stop recording and attach voice note";
      notifyChange();

      voiceTimer = setInterval(() => {
        voiceSeconds += 1;
        const m = Math.floor(voiceSeconds / 60);
        const s = String(voiceSeconds % 60).padStart(2, "0");
        voiceBtn.textContent = `⏹ ${m}:${s}`;
      }, 1000);

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunks.push(ev.data);
      };
      recorder.onstop = () => {
        const mime = (recorder.mimeType || chosenMime || "audio/webm").split(";")[0]!.trim();
        const ext = extensionForRecordedMime(mime, "audio");
        const stamp = new Date().toTimeString().slice(0, 8).replace(/:/g, "-");
        const blob = new Blob(chunks, { type: mime });
        stopVoiceCapture();
        notifyChange();
        if (blob.size > 0) {
          void addSingleBlob(blob, `voice-note-${stamp}${ext}`);
        }
      };
      recorder.start();
    } catch (err) {
      stopVoiceCapture();
      notifyChange();
      reportError(err instanceof Error ? err.message : "Microphone permission denied.");
    }
  };

  // Live Camera Video Clip Attachment (`🎥`)
  videoBtn.onclick = async () => {
    if (camOpen) {
      if (camRecorder && camRecorder.state === "recording") {
        camRecorder.stop();
      } else {
        closeCameraDrawer();
      }
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      reportError("Camera capture requires HTTPS or localhost.");
      return;
    }
    reportError("");
    try {
      try {
        camStream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 720 } },
          audio: true,
        });
      } catch {
        // Fallback to video-only if microphone is busy/unavailable
        camStream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: "user" },
          audio: false,
        });
      }
      camOpen = true;
      camVideo.srcObject = camStream;
      camDrawer.hidden = false;
      camStatus.textContent = "Camera preview — click Record Clip";
      camRecBtn.className = "btn primary sm mono";
      camRecBtn.textContent = "● Record Clip";
      videoBtn.className = `btn primary umw-att-btn-icon${btnSize}`;
      syncTrayVisibility();
      notifyChange();
    } catch (err) {
      closeCameraDrawer();
      reportError(err instanceof Error ? err.message : "Camera permission denied.");
    }
  };

  camRecBtn.onclick = () => {
    if (!camStream) return;
    if (camRecorder && camRecorder.state === "recording") {
      camRecorder.stop();
      return;
    }
    const chosenMime = pickSupportedRecorderMime([
      "video/webm;codecs=vp9,opus",
      "video/webm;codecs=vp8,opus",
      "video/webm",
      "video/mp4",
    ]);
    const chunks: BlobPart[] = [];
    const recorder = chosenMime
      ? new MediaRecorder(camStream, { mimeType: chosenMime })
      : new MediaRecorder(camStream);
    camRecorder = recorder;
    camSeconds = 0;
    camRecBtn.className = "btn danger sm mono";
    camRecBtn.textContent = "⏹ Stop & Attach (0:00)";
    camStatus.textContent = "● Recording video…";
    notifyChange();

    camTimer = setInterval(() => {
      camSeconds += 1;
      const m = Math.floor(camSeconds / 60);
      const s = String(camSeconds % 60).padStart(2, "0");
      camRecBtn.textContent = `⏹ Stop & Attach (${m}:${s})`;
    }, 1000);

    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) chunks.push(ev.data);
    };
    recorder.onstop = () => {
      const mime = (recorder.mimeType || chosenMime || "video/webm").split(";")[0]!.trim();
      const ext = extensionForRecordedMime(mime, "video");
      const stamp = new Date().toTimeString().slice(0, 8).replace(/:/g, "-");
      const blob = new Blob(chunks, { type: mime });
      closeCameraDrawer();
      if (blob.size > 0) {
        void addSingleBlob(blob, `video-clip-${stamp}${ext}`);
      }
    };
    recorder.start();
  };

  camCancelBtn.onclick = () => {
    closeCameraDrawer();
  };

  // Drag-and-Drop handlers on dropTarget
  let dragDepth = 0;
  const hasFilesInDrag = (e: DragEvent): boolean =>
    Boolean(e.dataTransfer && Array.from(e.dataTransfer.types || []).includes("Files"));

  const onDragEnter = (e: DragEvent) => {
    if (!hasFilesInDrag(e)) return;
    e.preventDefault();
    dragDepth += 1;
    dropOverlay.hidden = false;
  };
  const onDragOver = (e: DragEvent) => {
    if (!hasFilesInDrag(e)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    dropOverlay.hidden = false;
  };
  const onDragLeave = (e: DragEvent) => {
    if (!hasFilesInDrag(e)) return;
    e.preventDefault();
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) dropOverlay.hidden = true;
  };
  const onDrop = (e: DragEvent) => {
    if (!hasFilesInDrag(e)) return;
    e.preventDefault();
    dragDepth = 0;
    dropOverlay.hidden = true;
    const files = e.dataTransfer?.files;
    if (files && files.length > 0) {
      void addFiles(files);
      opts.textInput.focus();
    }
  };

  opts.dropTarget.addEventListener("dragenter", onDragEnter);
  opts.dropTarget.addEventListener("dragover", onDragOver);
  opts.dropTarget.addEventListener("dragleave", onDragLeave);
  opts.dropTarget.addEventListener("drop", onDrop);

  // Clipboard paste on textInput (screenshots & copied media files)
  const onPaste = (e: ClipboardEvent) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const mediaBlobs: File[] = [];
    for (const item of Array.from(items)) {
      if (item.kind === "file") {
        const f = item.getAsFile();
        if (f) mediaBlobs.push(f);
      }
    }
    if (mediaBlobs.length > 0) {
      e.preventDefault();
      void addFiles(mediaBlobs);
    }
  };
  opts.textInput.addEventListener("paste", onPaste as EventListener);

  return {
    trayEl,
    attachBtn,
    voiceBtn,
    videoBtn,
    addFiles,
    hasReadyAttachments() {
      return pending.some((p) => p.status === "ready" && Boolean(p.payload));
    },
    isBusy() {
      return (
        pending.some((p) => p.status === "processing") ||
        Boolean(voiceRecorder && voiceRecorder.state === "recording") ||
        Boolean(camRecorder && camRecorder.state === "recording")
      );
    },
    consumeReady() {
      const payloads: AttachmentWirePayload[] = [];
      const optimisticViews: RenderedAttachmentMeta[] = [];
      const remaining: PendingAttachmentEntry[] = [];
      for (const item of pending) {
        if (item.status === "ready" && item.payload) {
          payloads.push(item.payload);
          optimisticViews.push({
            id: item.localId,
            kind: item.kind,
            name: item.name,
            mimeType: item.mimeType,
            sizeBytes: item.sizeBytes,
            url: item.objectUrl,
            durationSec: item.payload.durationSec,
            transcript: item.payload.transcript,
          });
        } else {
          remaining.push(item);
        }
      }
      pending.length = 0;
      pending.push(...remaining);
      renderStrip();
      syncTrayVisibility();
      notifyChange();
      return { payloads, optimisticViews };
    },
    clear() {
      stopVoiceCapture();
      closeCameraDrawer();
      for (const p of pending) URL.revokeObjectURL(p.objectUrl);
      pending.length = 0;
      renderStrip();
      syncTrayVisibility();
      notifyChange();
    },
    dispose() {
      disposed = true;
      stopVoiceCapture();
      closeCameraDrawer();
      for (const p of pending) URL.revokeObjectURL(p.objectUrl);
      pending.length = 0;
      opts.dropTarget.removeEventListener("dragenter", onDragEnter);
      opts.dropTarget.removeEventListener("dragover", onDragOver);
      opts.dropTarget.removeEventListener("dragleave", onDragLeave);
      opts.dropTarget.removeEventListener("drop", onDrop);
      opts.textInput.removeEventListener("paste", onPaste as EventListener);
      dropOverlay.remove();
      trayEl.remove();
    },
  };
}
