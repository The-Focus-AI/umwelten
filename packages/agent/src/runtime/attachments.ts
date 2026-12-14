import { randomBytes } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { mkdir, stat, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, join } from "node:path";
import type { ImageContent, TextContent, UserMessage } from "@earendil-works/pi-ai";

export const MAX_CHAT_BODY_BYTES = 64 * 1024 * 1024;
export const MAX_ATTACHMENT_BYTES = 32 * 1024 * 1024;
export const MAX_ATTACHMENTS_PER_MESSAGE = 8;
export const MAX_PREVIEW_FRAMES_PER_ATTACHMENT = 4;

export type ChatAttachmentKind = "image" | "audio" | "video" | "file";

export interface ChatAttachmentPreviewFrameInput {
  mimeType?: string;
  dataBase64: string;
  timestampSec?: number;
}

export interface ChatAttachmentInput {
  name?: string;
  mimeType?: string;
  dataBase64: string;
  transcript?: string;
  durationSec?: number;
  previewFrames?: ChatAttachmentPreviewFrameInput[];
}

export interface ChatAttachmentView {
  id: string;
  kind: ChatAttachmentKind;
  name: string;
  mimeType: string;
  sizeBytes: number;
  url: string;
  durationSec?: number;
  transcript?: string;
}

export interface IngestedChatAttachment extends ChatAttachmentView {
  filePath?: string;
  inlineImages: ImageContent[];
  frameTimestampsSec?: number[];
}

export interface AttachmentStoreRecord {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  filePath?: string;
  buffer?: Buffer;
}

export interface AttachmentStore {
  save(params: {
    id: string;
    name: string;
    mimeType: string;
    buffer: Buffer;
  }): Promise<AttachmentStoreRecord>;
  serve(req: IncomingMessage, res: ServerResponse, rawId: string): Promise<boolean>;
}

const SAFE_ATTACHMENT_ID = /^att-[a-zA-Z0-9._-]+$/;

const VISION_INLINE_IMAGE_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);

const EXT_BY_MIME: Record<string, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "image/svg+xml": ".svg",
  "image/bmp": ".bmp",
  "image/avif": ".avif",
  "audio/wav": ".wav",
  "audio/x-wav": ".wav",
  "audio/wave": ".wav",
  "audio/mpeg": ".mp3",
  "audio/mp3": ".mp3",
  "audio/mp4": ".m4a",
  "audio/x-m4a": ".m4a",
  "audio/aac": ".aac",
  "audio/ogg": ".ogg",
  "audio/webm": ".webm",
  "audio/flac": ".flac",
  "video/mp4": ".mp4",
  "video/webm": ".webm",
  "video/quicktime": ".mov",
  "video/ogg": ".ogv",
};

const MIME_BY_ATTACHMENT_EXT: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".bmp": "image/bmp",
  ".avif": "image/avif",
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".ogg": "audio/ogg",
  ".flac": "audio/flac",
  ".webm": "video/webm",
  ".weba": "audio/webm",
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".mov": "video/quicktime",
  ".ogv": "video/ogg",
};

const ATTACHMENTS_BLOCK_RE = /<chat-attachments>[\s\S]*?<\/chat-attachments>/g;
const ATTACHMENTS_JSON_RE = /<!--chat-attachments-json:([^\n]*?)-->/;

function stripDataUrlPrefix(raw: string): { mimeFromHeader?: string; base64: string } {
  const trimmed = raw.trim();
  const match = trimmed.match(/^data:([^;,]+)?(?:;[^,]*)?;base64,([\s\S]+)$/i);
  if (match) {
    return {
      mimeFromHeader: match[1]?.trim().toLowerCase() || undefined,
      base64: match[2]!.replace(/\s+/g, ""),
    };
  }
  return { base64: trimmed.replace(/\s+/g, "") };
}

export function classifyAttachmentMime(mimeType: string): ChatAttachmentKind {
  const lower = mimeType.toLowerCase().split(";")[0]!.trim();
  if (lower.startsWith("image/")) return "image";
  if (lower.startsWith("audio/")) return "audio";
  if (lower.startsWith("video/")) return "video";
  return "file";
}

function normalizeMimeType(rawMime?: string, fileName?: string): string {
  const clean = (rawMime ?? "").toLowerCase().split(";")[0]!.trim();
  if (clean && clean !== "application/octet-stream") {
    if (clean === "image/jpg") return "image/jpeg";
    if (clean === "audio/x-wav" || clean === "audio/wave") return "audio/wav";
    if (clean === "audio/mp3") return "audio/mpeg";
    if (clean === "audio/x-m4a") return "audio/mp4";
    return clean;
  }
  const ext = fileName ? extname(fileName).toLowerCase() : "";
  return MIME_BY_ATTACHMENT_EXT[ext] ?? (clean || "application/octet-stream");
}

function sanitizeAttachmentFilename(rawName: string | undefined, mimeType: string, kind: ChatAttachmentKind): {
  displayName: string;
  storedId: string;
} {
  const fallbackExt =
    mimeType === "audio/webm"
      ? ".weba"
      : (EXT_BY_MIME[mimeType] ?? (kind === "image" ? ".png" : kind === "audio" ? ".wav" : kind === "video" ? ".mp4" : ".bin"));
  const trimmed = (rawName ?? "").trim();
  const rawExt = trimmed ? extname(trimmed).toLowerCase() : "";
  const safeExt = /^[.][a-z0-9]{1,8}$/.test(rawExt) ? rawExt : fallbackExt;
  const stemRaw = trimmed ? trimmed.slice(0, trimmed.length - rawExt.length) : kind;
  const safeStem =
    stemRaw
      .replace(/[^a-zA-Z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || kind;
  const displayName = trimmed
    ? trimmed.replace(/[\r\n\t\0/\\]+/g, "_").slice(0, 96)
    : `${safeStem}${safeExt}`;
  // Distinguish audio/webm vs video/webm on disk when serving by extension
  const diskExt =
    kind === "audio" && safeExt === ".webm" ? ".weba" : safeExt;
  const storedId = `att-${Date.now()}-${randomBytes(4).toString("hex")}-${safeStem}${diskExt}`;
  return { displayName, storedId };
}

function formatBytesHuman(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDurationHuman(sec?: number): string {
  if (typeof sec !== "number" || !Number.isFinite(sec) || sec <= 0) return "";
  const total = Math.round(sec);
  const m = Math.floor(total / 60);
  const s = String(total % 60).padStart(2, "0");
  return `${m}:${s}`;
}

export function parseChatAttachmentInputs(raw: unknown): ChatAttachmentInput[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    throw new Error("attachments must be an array");
  }
  if (raw.length > MAX_ATTACHMENTS_PER_MESSAGE) {
    throw new Error(`Too many attachments (maximum ${MAX_ATTACHMENTS_PER_MESSAGE} per message)`);
  }
  const out: ChatAttachmentInput[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (!item || typeof item !== "object") {
      throw new Error(`Attachment #${i + 1} must be an object`);
    }
    const rec = item as Record<string, unknown>;
    const rawData =
      typeof rec.dataBase64 === "string"
        ? rec.dataBase64
        : typeof rec.data === "string"
          ? rec.data
          : "";
    if (!rawData.trim()) {
      throw new Error(`Attachment #${i + 1} is missing dataBase64`);
    }
    const previewFrames: ChatAttachmentPreviewFrameInput[] = [];
    if (Array.isArray(rec.previewFrames)) {
      for (const pf of rec.previewFrames.slice(0, MAX_PREVIEW_FRAMES_PER_ATTACHMENT)) {
        if (!pf || typeof pf !== "object") continue;
        const pfRec = pf as Record<string, unknown>;
        const pfData = typeof pfRec.dataBase64 === "string" ? pfRec.dataBase64.trim() : "";
        if (!pfData) continue;
        previewFrames.push({
          ...(typeof pfRec.mimeType === "string" ? { mimeType: pfRec.mimeType } : {}),
          dataBase64: pfData,
          ...(typeof pfRec.timestampSec === "number" && Number.isFinite(pfRec.timestampSec)
            ? { timestampSec: pfRec.timestampSec }
            : {}),
        });
      }
    }
    out.push({
      ...(typeof rec.name === "string" ? { name: rec.name } : {}),
      ...(typeof rec.mimeType === "string" ? { mimeType: rec.mimeType } : {}),
      dataBase64: rawData,
      ...(typeof rec.transcript === "string" && rec.transcript.trim()
        ? { transcript: rec.transcript.trim() }
        : {}),
      ...(typeof rec.durationSec === "number" && Number.isFinite(rec.durationSec) && rec.durationSec >= 0
        ? { durationSec: rec.durationSec }
        : {}),
      ...(previewFrames.length > 0 ? { previewFrames } : {}),
    });
  }
  return out;
}

export async function ingestChatAttachments(params: {
  inputs: ChatAttachmentInput[];
  store: AttachmentStore;
  urlPrefix?: string;
  transcribeAudio?: (audioBytes: Buffer, mimeType: string, name: string) => Promise<string | undefined>;
}): Promise<IngestedChatAttachment[]> {
  const urlPrefix = (params.urlPrefix ?? "/api/attachments").replace(/\/$/, "");
  const out: IngestedChatAttachment[] = [];

  for (let i = 0; i < params.inputs.length; i++) {
    const input = params.inputs[i]!;
    const { mimeFromHeader, base64 } = stripDataUrlPrefix(input.dataBase64);
    if (!base64) {
      throw new Error(`Attachment #${i + 1} has empty base64 payload`);
    }
    const buffer = Buffer.from(base64, "base64");
    if (buffer.byteLength === 0) {
      throw new Error(`Attachment #${i + 1} decoded to 0 bytes`);
    }
    if (buffer.byteLength > MAX_ATTACHMENT_BYTES) {
      throw new Error(
        `Attachment "${input.name || `#${i + 1}`}" exceeds ${Math.round(MAX_ATTACHMENT_BYTES / (1024 * 1024))} MB limit`,
      );
    }

    const mimeType = normalizeMimeType(input.mimeType ?? mimeFromHeader, input.name);
    const kind = classifyAttachmentMime(mimeType);
    const { displayName, storedId } = sanitizeAttachmentFilename(input.name, mimeType, kind);

    const saved = await params.store.save({
      id: storedId,
      name: displayName,
      mimeType,
      buffer,
    });

    let transcript = input.transcript?.trim() || undefined;
    if (!transcript && kind === "audio" && params.transcribeAudio) {
      try {
        const stt = await params.transcribeAudio(buffer, mimeType, displayName);
        if (stt && stt.trim()) transcript = stt.trim();
      } catch {
        // Non-fatal: audio attachment still succeeds when Speech-to-Text is unavailable
      }
    }

    const inlineImages: ImageContent[] = [];
    const frameTimestampsSec: number[] = [];

    if (kind === "image") {
      const preview = input.previewFrames?.[0];
      if (preview) {
        const stripped = stripDataUrlPrefix(preview.dataBase64);
        const pfMime = normalizeMimeType(preview.mimeType ?? stripped.mimeFromHeader, "preview.jpg");
        if (stripped.base64 && VISION_INLINE_IMAGE_MIMES.has(pfMime)) {
          inlineImages.push({ type: "image", mimeType: pfMime, data: stripped.base64 });
        }
      } else if (VISION_INLINE_IMAGE_MIMES.has(mimeType)) {
        inlineImages.push({ type: "image", mimeType, data: base64 });
      }
    } else if (kind === "video" && input.previewFrames?.length) {
      for (const frame of input.previewFrames.slice(0, MAX_PREVIEW_FRAMES_PER_ATTACHMENT)) {
        const stripped = stripDataUrlPrefix(frame.dataBase64);
        const pfMime = normalizeMimeType(frame.mimeType ?? stripped.mimeFromHeader, "frame.jpg");
        if (stripped.base64 && VISION_INLINE_IMAGE_MIMES.has(pfMime)) {
          inlineImages.push({ type: "image", mimeType: pfMime, data: stripped.base64 });
          if (typeof frame.timestampSec === "number") {
            frameTimestampsSec.push(Number(frame.timestampSec.toFixed(2)));
          }
        }
      }
    }

    out.push({
      id: saved.id,
      kind,
      name: displayName,
      mimeType,
      sizeBytes: buffer.byteLength,
      url: `${urlPrefix}/${encodeURIComponent(saved.id)}`,
      ...(saved.filePath ? { filePath: saved.filePath } : {}),
      ...(input.durationSec !== undefined ? { durationSec: Number(input.durationSec.toFixed(2)) } : {}),
      ...(transcript ? { transcript } : {}),
      inlineImages,
      ...(frameTimestampsSec.length > 0 ? { frameTimestampsSec } : {}),
    });
  }

  return out;
}

export function buildMultimodalUserInput(params: {
  text: string;
  attachments: IngestedChatAttachment[];
  includeDiskPaths?: boolean;
}): UserMessage["content"] {
  const cleanText = params.text.trim();
  if (params.attachments.length === 0) {
    return cleanText;
  }

  const views: ChatAttachmentView[] = params.attachments.map((a) => ({
    id: a.id,
    kind: a.kind,
    name: a.name,
    mimeType: a.mimeType,
    sizeBytes: a.sizeBytes,
    url: a.url,
    ...(a.durationSec !== undefined ? { durationSec: a.durationSec } : {}),
    ...(a.transcript ? { transcript: a.transcript } : {}),
  }));

  const summaryLines: string[] = [
    "<chat-attachments>",
    `<!--chat-attachments-json:${JSON.stringify(views)}-->`,
  ];

  for (const att of params.attachments) {
    const dur = formatDurationHuman(att.durationSec);
    const metaParts = [
      att.mimeType,
      formatBytesHuman(att.sizeBytes),
      ...(dur ? [`duration ${dur}`] : []),
      ...(params.includeDiskPaths && att.filePath ? [`file: ${att.filePath}`] : []),
      `url: ${att.url}`,
    ];
    summaryLines.push(`- [${att.kind}] "${att.name}" (${metaParts.join(", ")})`);
    if (att.kind === "video" && att.inlineImages.length > 0) {
      const tsNote =
        att.frameTimestampsSec && att.frameTimestampsSec.length > 0
          ? ` at ${att.frameTimestampsSec.map((s) => `${s}s`).join(", ")}`
          : "";
      summaryLines.push(
        `  Extracted ${att.inlineImages.length} video keyframe${att.inlineImages.length === 1 ? "" : "s"}${tsNote} attached below as inline images.`,
      );
    }
    if (att.transcript) {
      summaryLines.push(`  Spoken audio transcript: "${att.transcript}"`);
    }
  }
  summaryLines.push("</chat-attachments>");

  const blocks: (TextContent | ImageContent)[] = [];
  if (cleanText) {
    blocks.push({ type: "text", text: cleanText });
  } else {
    // Provide a natural instruction when the user submits media with no accompanying text
    const kinds = [...new Set(params.attachments.map((a) => a.kind))];
    const defaultLead =
      kinds.length === 1 && kinds[0] === "audio" && params.attachments[0]?.transcript
        ? params.attachments[0].transcript
        : "Please review the attached media.";
    if (defaultLead !== cleanText) {
      blocks.push({ type: "text", text: `\u2063${defaultLead}` });
    }
  }
  blocks.push({ type: "text", text: summaryLines.join("\n") });

  for (const att of params.attachments) {
    for (const img of att.inlineImages) {
      blocks.push(img);
    }
  }

  return blocks;
}

export function summarizeTurnPrompt(text: string, attachments: ChatAttachmentView[]): string {
  const clean = text.trim();
  if (clean) return clean;
  const firstTranscript = attachments.find((a) => a.transcript)?.transcript?.trim();
  if (firstTranscript) return firstTranscript;
  if (attachments.length === 1) {
    const a = attachments[0]!;
    const label =
      a.kind === "image"
        ? "Image"
        : a.kind === "audio"
          ? "Voice / audio"
          : a.kind === "video"
            ? "Video"
            : "File";
    return `${label}: ${a.name}`;
  }
  if (attachments.length > 1) {
    return `${attachments.length} attachments (${attachments.map((a) => a.name).join(", ")})`;
  }
  return "";
}

export function extractUserMessageParts(content: unknown): {
  text: string;
  attachments: ChatAttachmentView[];
  summaryText: string;
} {
  if (typeof content === "string") {
    const { cleanedText, attachments } = stripAttachmentBlocks(content);
    return {
      text: cleanedText,
      attachments,
      summaryText: summarizeTurnPrompt(cleanedText, attachments),
    };
  }
  if (!Array.isArray(content)) {
    return { text: "", attachments: [], summaryText: "" };
  }

  const textParts: string[] = [];
  const attachments: ChatAttachmentView[] = [];
  const rawImages: ImageContent[] = [];

  for (const block of content) {
    if (typeof block === "string") {
      const { cleanedText, attachments: found } = stripAttachmentBlocks(block);
      if (cleanedText) textParts.push(cleanedText);
      attachments.push(...found);
      continue;
    }
    if (!block || typeof block !== "object") continue;
    const rec = block as { type?: unknown; text?: unknown; mimeType?: unknown; data?: unknown };
    if (rec.type === "text" && typeof rec.text === "string") {
      // Blocks prefixed with U+2063 (INVISIBLE SEPARATOR) were auto-synthesized for empty-text media turns
      if (rec.text.startsWith("\u2063")) {
        continue;
      }
      const { cleanedText, attachments: found } = stripAttachmentBlocks(rec.text);
      if (cleanedText) textParts.push(cleanedText);
      attachments.push(...found);
    } else if (
      rec.type === "image" &&
      typeof rec.mimeType === "string" &&
      typeof rec.data === "string"
    ) {
      rawImages.push({ type: "image", mimeType: rec.mimeType, data: rec.data });
    }
  }

  // Fallback for external/A2A UserMessages containing raw ImageContent without a <chat-attachments> manifest
  if (attachments.length === 0 && rawImages.length > 0) {
    rawImages.forEach((img, idx) => {
      const ext = EXT_BY_MIME[img.mimeType] ?? ".png";
      attachments.push({
        id: `inline-${idx + 1}`,
        kind: "image",
        name: `image-${idx + 1}${ext}`,
        mimeType: img.mimeType,
        sizeBytes: Math.floor((img.data.length * 3) / 4),
        url: `data:${img.mimeType};base64,${img.data}`,
      });
    });
  }

  const joinedText = textParts.join("\n").trim();
  return {
    text: joinedText,
    attachments,
    summaryText: summarizeTurnPrompt(joinedText, attachments),
  };
}

function stripAttachmentBlocks(raw: string): {
  cleanedText: string;
  attachments: ChatAttachmentView[];
} {
  const attachments: ChatAttachmentView[] = [];
  const matches = raw.match(ATTACHMENTS_BLOCK_RE);
  if (matches) {
    for (const block of matches) {
      const jsonMatch = block.match(ATTACHMENTS_JSON_RE);
      if (jsonMatch?.[1]) {
        try {
          const parsed = JSON.parse(jsonMatch[1]) as unknown;
          if (Array.isArray(parsed)) {
            for (const item of parsed) {
              if (
                item &&
                typeof item === "object" &&
                typeof (item as ChatAttachmentView).id === "string" &&
                typeof (item as ChatAttachmentView).url === "string"
              ) {
                attachments.push(item as ChatAttachmentView);
              }
            }
          }
        } catch {
          // Ignore malformed comment payload
        }
      }
    }
  }
  const cleanedText = raw.replace(ATTACHMENTS_BLOCK_RE, "").trim();
  return { cleanedText, attachments };
}

function parseByteRange(
  rangeHeader: string | undefined,
  totalBytes: number,
): { start: number; end: number } | "invalid" | undefined {
  if (!rangeHeader || !rangeHeader.startsWith("bytes=")) return undefined;
  const spec = rangeHeader.slice("bytes=".length).split(",")[0]?.trim() ?? "";
  const match = spec.match(/^(\d*)-(\d*)$/);
  if (!match) return "invalid";
  const [, startStr, endStr] = match;
  if (!startStr && !endStr) return "invalid";

  if (!startStr) {
    const suffixLen = Number(endStr);
    if (!Number.isFinite(suffixLen) || suffixLen <= 0) return "invalid";
    if (totalBytes === 0) return "invalid";
    const start = Math.max(0, totalBytes - suffixLen);
    return { start, end: totalBytes - 1 };
  }

  const start = Number(startStr);
  const end = endStr ? Math.min(Number(endStr), totalBytes - 1) : totalBytes - 1;
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= totalBytes || end < start) {
    return "invalid";
  }
  return { start, end };
}

const ATTACHMENT_SECURITY_HEADERS: Record<string, string> = {
  "accept-ranges": "bytes",
  "cache-control": "private, max-age=3600",
  "x-content-type-options": "nosniff",
  "content-security-policy":
    "default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'",
};

export function createDiskAttachmentStore(dir: string): AttachmentStore {
  return {
    async save({ id, name, mimeType, buffer }) {
      if (!SAFE_ATTACHMENT_ID.test(id)) {
        throw new Error("Invalid attachment identifier");
      }
      await mkdir(dir, { recursive: true });
      const filePath = join(dir, id);
      await writeFile(filePath, buffer, { mode: 0o644 });
      return {
        id,
        name,
        mimeType,
        sizeBytes: buffer.byteLength,
        filePath,
      };
    },
    async serve(req, res, rawId) {
      if (req.method !== "GET" && req.method !== "HEAD") return false;
      let id: string;
      try {
        id = decodeURIComponent(rawId);
      } catch {
        res.writeHead(400, { "content-type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: "Invalid attachment path" }));
        return true;
      }
      if (!SAFE_ATTACHMENT_ID.test(id)) {
        res.writeHead(403, { "content-type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: "Invalid attachment filename" }));
        return true;
      }
      const filePath = join(dir, id);
      if (!existsSync(filePath)) {
        res.writeHead(404, { "content-type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: "Attachment not found" }));
        return true;
      }
      const st = await stat(filePath);
      if (!st.isFile()) {
        res.writeHead(404, { "content-type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: "Attachment not found" }));
        return true;
      }
      const total = st.size;
      const ext = extname(id).toLowerCase();
      const contentType = MIME_BY_ATTACHMENT_EXT[ext] ?? "application/octet-stream";
      const range = parseByteRange(req.headers.range, total);

      if (range === "invalid") {
        res.writeHead(416, {
          ...ATTACHMENT_SECURITY_HEADERS,
          "content-range": `bytes */${total}`,
        });
        res.end();
        return true;
      }

      if (range) {
        const chunkLen = range.end - range.start + 1;
        res.writeHead(206, {
          ...ATTACHMENT_SECURITY_HEADERS,
          "content-type": contentType,
          "content-range": `bytes ${range.start}-${range.end}/${total}`,
          "content-length": String(chunkLen),
        });
        if (req.method === "HEAD") {
          res.end();
          return true;
        }
        createReadStream(filePath, { start: range.start, end: range.end }).pipe(res);
        return true;
      }

      res.writeHead(200, {
        ...ATTACHMENT_SECURITY_HEADERS,
        "content-type": contentType,
        "content-length": String(total),
      });
      if (req.method === "HEAD") {
        res.end();
        return true;
      }
      createReadStream(filePath).pipe(res);
      return true;
    },
  };
}

export function createMemoryAttachmentStore(): AttachmentStore {
  const records = new Map<string, { buffer: Buffer; mimeType: string; name: string }>();
  return {
    async save({ id, name, mimeType, buffer }) {
      if (!SAFE_ATTACHMENT_ID.test(id)) {
        throw new Error("Invalid attachment identifier");
      }
      records.set(id, { buffer: Buffer.from(buffer), mimeType, name });
      return {
        id,
        name,
        mimeType,
        sizeBytes: buffer.byteLength,
      };
    },
    async serve(req, res, rawId) {
      if (req.method !== "GET" && req.method !== "HEAD") return false;
      let id: string;
      try {
        id = decodeURIComponent(rawId);
      } catch {
        res.writeHead(400, { "content-type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: "Invalid attachment path" }));
        return true;
      }
      if (!SAFE_ATTACHMENT_ID.test(id)) {
        res.writeHead(403, { "content-type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: "Invalid attachment filename" }));
        return true;
      }
      const found = records.get(id);
      if (!found) {
        res.writeHead(404, { "content-type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: "Attachment not found" }));
        return true;
      }
      const total = found.buffer.byteLength;
      const range = parseByteRange(req.headers.range, total);
      if (range === "invalid") {
        res.writeHead(416, {
          ...ATTACHMENT_SECURITY_HEADERS,
          "content-range": `bytes */${total}`,
        });
        res.end();
        return true;
      }
      if (range) {
        const slice = found.buffer.subarray(range.start, range.end + 1);
        res.writeHead(206, {
          ...ATTACHMENT_SECURITY_HEADERS,
          "content-type": found.mimeType,
          "content-range": `bytes ${range.start}-${range.end}/${total}`,
          "content-length": String(slice.byteLength),
        });
        res.end(req.method === "HEAD" ? undefined : slice);
        return true;
      }
      res.writeHead(200, {
        ...ATTACHMENT_SECURITY_HEADERS,
        "content-type": found.mimeType,
        "content-length": String(total),
      });
      res.end(req.method === "HEAD" ? undefined : found.buffer);
      return true;
    },
  };
}
