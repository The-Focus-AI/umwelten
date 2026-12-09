import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer, type RawData } from "ws";

/**
 * Decode Node 26 / browser WebSocket `MessageEvent.data` (`string`, `Blob`, `ArrayBuffer`, or typed array) to UTF-8 string.
 * Required for upstream endpoints like Gemini Live `BidiGenerateContent` that send JSON in binary frames (`Blob`).
 */
export async function decodeWsData(data: unknown): Promise<string> {
  if (typeof data === "string") return data;
  if (Buffer.isBuffer(data)) return data.toString("utf8");
  if (Array.isArray(data)) return Buffer.concat(data as Buffer[]).toString("utf8");
  if (data instanceof Blob) return data.text();
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString("utf8");
  if (ArrayBuffer.isView(data)) {
    return Buffer.from(
      data.buffer,
      data.byteOffset,
      data.byteLength,
    ).toString("utf8");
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

function rawDataToBuffer(data: RawData): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.from(data);
}

function wrapWsSocket(socket: WebSocket): WsConnection {
  const textListeners = new Set<(text: string) => void>();
  const binaryListeners = new Set<(data: Buffer) => void>();
  const closeListeners = new Set<(code?: number, reason?: string) => void>();
  let closed = false;

  const emitClose = (code?: number, reason?: string) => {
    if (closed) return;
    closed = true;
    for (const cb of [...closeListeners]) {
      try {
        cb(code, reason);
      } catch {
        // ignore listener failure on teardown
      }
    }
  };

  socket.on("message", (data: RawData, isBinary: boolean) => {
    if (isBinary) {
      const buf = rawDataToBuffer(data);
      for (const cb of [...binaryListeners]) cb(buf);
    } else {
      const text = rawDataToBuffer(data).toString("utf8");
      for (const cb of [...textListeners]) cb(text);
    }
  });

  socket.on("close", (code, reasonBuf) => {
    emitClose(code, reasonBuf.toString("utf8"));
  });

  socket.on("error", () => {
    emitClose(1006, "socket error");
  });

  return {
    sendText(text: string) {
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(text);
      }
    },
    sendJson(payload: unknown) {
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify(payload));
      }
    },
    sendBinary(data: Buffer | Uint8Array) {
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(data, { binary: true });
      }
    },
    close(code = 1000, reason = "") {
      if (closed) return;
      try {
        if (code === 1005 || code === 1006 || code === 1015) {
          socket.terminate();
        } else {
          socket.close(code, reason);
        }
      } catch {
        socket.terminate();
      }
    },
    isOpen() {
      return !closed && socket.readyState === WebSocket.OPEN;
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
}

/**
 * Create an HTTP `upgrade` handler for `serveAgent({ onUpgrade })` backed by
 * `ws` (`WebSocketServer({ noServer: true })`).
 */
export function createWsUpgradeHandler(
  pathname: string,
  onConnection: (ws: WsConnection, req: IncomingMessage) => void,
): (req: IncomingMessage, socket: Duplex, head: Buffer) => boolean {
  const wss = new WebSocketServer({ noServer: true });

  return (req, socket, head) => {
    const reqPath = new URL(req.url ?? "/", "http://localhost").pathname;
    if (reqPath !== pathname) return false;
    const upgrade = String(req.headers.upgrade ?? "").toLowerCase();
    const key = req.headers["sec-websocket-key"];
    if (upgrade !== "websocket" || typeof key !== "string" || !key.trim()) {
      return false;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      onConnection(wrapWsSocket(ws), req);
    });
    return true;
  };
}
