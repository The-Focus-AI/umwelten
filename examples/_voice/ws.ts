import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

/**
 * Decode Node 26 / browser WebSocket `MessageEvent.data` (`string`, `Blob`, `ArrayBuffer`, or typed array) to UTF-8 string.
 * Required for upstream endpoints like Gemini Live `BidiGenerateContent` that send JSON in binary frames (`Blob`).
 */
export async function decodeWsData(data: unknown): Promise<string> {
  if (typeof data === "string") return data;
  if (data instanceof Blob) return data.text();
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString("utf8");
  if (ArrayBuffer.isView(data)) {
    return Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("utf8");
  }
  return String(data ?? "");
}

export interface WsConnection {
  sendText(text: string): void;
  sendJson(payload: unknown): void;
  sendBinary(data: Buffer | Uint8Array): void;
  close(code?: number, reason?: string): void;
  isOpen(): boolean;
  onText(cb: (text: string) => void): () => void;
  onBinary(cb: (data: Buffer) => void): () => void;
  onClose(cb: (code?: number, reason?: string) => void): () => void;
}

function encodeFrame(opcode: number, payload: Buffer): Buffer {
  const len = payload.length;
  let header: Buffer;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
  } else if (len <= 0xffff) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

/**
 * Minimal zero-dependency RFC 6455 WebSocket server connection for `serveAgent({ onUpgrade })`.
 */
export function upgradeWebSocket(
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer,
): WsConnection | null {
  const upgrade = String(req.headers.upgrade ?? "").toLowerCase();
  const key = req.headers["sec-websocket-key"];
  if (upgrade !== "websocket" || typeof key !== "string" || !key.trim()) {
    return null;
  }

  const accept = createHash("sha1")
    .update(`${key.trim()}${WS_GUID}`, "utf8")
    .digest("base64");

  const lines = [
    "HTTP/1.1 101 Switching Protocols",
    "Upgrade: websocket",
    "Connection: Upgrade",
    `Sec-WebSocket-Accept: ${accept}`,
    "",
    "",
  ];
  socket.write(lines.join("\r\n"));

  const textListeners = new Set<(text: string) => void>();
  const binaryListeners = new Set<(data: Buffer) => void>();
  const closeListeners = new Set<(code?: number, reason?: string) => void>();

  let open = true;
  let buffer: Buffer = head.length > 0 ? Buffer.from(head) : Buffer.alloc(0);
  let fragOpcode: number | null = null;
  let fragChunks: Buffer[] = [];

  const emitClose = (code?: number, reason?: string) => {
    if (!open) return;
    open = false;
    for (const cb of [...closeListeners]) {
      try {
        cb(code, reason);
      } catch {
        // ignore listener failure on teardown
      }
    }
  };

  const writeFrame = (opcode: number, payload: Buffer) => {
    if (!open || socket.destroyed) return;
    try {
      socket.write(encodeFrame(opcode, payload));
    } catch {
      emitClose(1006, "write error");
    }
  };

  const processBuffer = () => {
    while (buffer.length >= 2) {
      const b0 = buffer[0]!;
      const b1 = buffer[1]!;
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (buffer.length < offset + 2) return;
        payloadLen = buffer.readUInt16BE(offset);
        offset += 2;
      } else if (payloadLen === 127) {
        if (buffer.length < offset + 8) return;
        const bigLen = buffer.readBigUInt64BE(offset);
        if (bigLen > BigInt(16 * 1024 * 1024)) {
          conn.close(1009, "Frame too large");
          return;
        }
        payloadLen = Number(bigLen);
        offset += 8;
      }

      const maskLen = masked ? 4 : 0;
      if (buffer.length < offset + maskLen + payloadLen) return;

      let mask: Buffer | undefined;
      if (masked) {
        mask = buffer.subarray(offset, offset + 4);
        offset += 4;
      }

      const payload = Buffer.from(buffer.subarray(offset, offset + payloadLen));
      buffer = buffer.subarray(offset + payloadLen);

      if (mask) {
        for (let i = 0; i < payload.length; i++) {
          payload[i] = payload[i]! ^ mask[i & 3]!;
        }
      }

      if (opcode === 0x8) {
        const code = payload.length >= 2 ? payload.readUInt16BE(0) : 1000;
        const reason = payload.length > 2 ? payload.subarray(2).toString("utf8") : "";
        writeFrame(0x8, payload.subarray(0, 2));
        socket.end();
        emitClose(code, reason);
        return;
      }
      if (opcode === 0x9) {
        writeFrame(0x0a, payload);
        continue;
      }
      if (opcode === 0x0a) {
        continue;
      }

      if (opcode === 0x1 || opcode === 0x2) {
        if (fin) {
          if (opcode === 0x1) {
            const text = payload.toString("utf8");
            for (const cb of [...textListeners]) cb(text);
          } else {
            for (const cb of [...binaryListeners]) cb(payload);
          }
        } else {
          fragOpcode = opcode;
          fragChunks = [payload];
        }
      } else if (opcode === 0x0 && fragOpcode !== null) {
        fragChunks.push(payload);
        if (fin) {
          const full = Buffer.concat(fragChunks);
          const kind = fragOpcode;
          fragOpcode = null;
          fragChunks = [];
          if (kind === 0x1) {
            const text = full.toString("utf8");
            for (const cb of [...textListeners]) cb(text);
          } else {
            for (const cb of [...binaryListeners]) cb(full);
          }
        }
      }
    }
  };

  socket.on("data", (chunk: Buffer) => {
    if (!open) return;
    buffer = buffer.length > 0 ? Buffer.concat([buffer, chunk]) : chunk;
    processBuffer();
  });

  socket.on("error", () => {
    emitClose(1006, "socket error");
  });

  socket.on("close", () => {
    emitClose(1006, "socket closed");
  });

  const conn: WsConnection = {
    sendText(text: string) {
      writeFrame(0x1, Buffer.from(text, "utf8"));
    },
    sendJson(payload: unknown) {
      writeFrame(0x1, Buffer.from(JSON.stringify(payload), "utf8"));
    },
    sendBinary(data: Buffer | Uint8Array) {
      writeFrame(0x2, Buffer.isBuffer(data) ? data : Buffer.from(data));
    },
    close(code = 1000, reason = "") {
      if (!open) return;
      const reasonBuf = Buffer.from(reason, "utf8");
      const payload = Buffer.allocUnsafe(2 + reasonBuf.length);
      payload.writeUInt16BE(code, 0);
      reasonBuf.copy(payload, 2);
      writeFrame(0x8, payload);
      socket.end();
      emitClose(code, reason);
    },
    isOpen() {
      return open && !socket.destroyed;
    },
    onText(cb) {
      textListeners.add(cb);
      return () => textListeners.delete(cb);
    },
    onBinary(cb) {
      binaryListeners.add(cb);
      return () => binaryListeners.delete(cb);
    },
    onClose(cb) {
      closeListeners.add(cb);
      return () => closeListeners.delete(cb);
    },
  };

  if (buffer.length > 0) {
    queueMicrotask(processBuffer);
  }

  return conn;
}
