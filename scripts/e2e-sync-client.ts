import { createHash, randomBytes } from "node:crypto";
import { request as httpRequest } from "node:http";
import type { Duplex } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { asRecord, isNumber, isRecord, isString, parseJsonUnknown } from "./e2e-types.ts";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

export interface SyncMessage {
  type: string;
  raw: Record<string, unknown>;
}

export interface BoardWsClient {
  messages: SyncMessage[];
  closeCode: number | null;
  sendJson: (payload: Record<string, unknown>) => void;
  waitForMsg: (pred: (m: SyncMessage) => boolean, timeoutMs?: number) => Promise<SyncMessage>;
  waitForClose: (timeoutMs?: number) => Promise<number>;
  close: () => void;
}

export class WsUpgradeError extends Error {
  readonly statusCode: number;
  constructor(statusCode: number, message: string) {
    super(message);
    this.statusCode = statusCode;
  }
}

function encodeWsFrame(opcode: number, payload: Buffer): Buffer {
  const mask = randomBytes(4);
  const len = payload.length;
  const header =
    len < 126
      ? Buffer.from([0x80 | opcode, 0x80 | len])
      : Buffer.from([0x80 | opcode, 0x80 | 126, (len >> 8) & 0xff, len & 0xff]);
  const masked = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) {
    masked[i] = (payload[i] ?? 0) ^ (mask[i % 4] ?? 0);
  }
  return Buffer.concat([header, mask, masked]);
}

function decodeOneFrame(buf: Buffer): { opcode: number; payload: Buffer; consumed: number } | null {
  if (buf.length < 2) return null;
  const b0 = buf[0] ?? 0;
  const b1 = buf[1] ?? 0;
  let offset = 2;
  let len = b1 & 0x7f;
  if (len === 126) {
    if (buf.length < 4) return null;
    len = buf.readUInt16BE(2);
    offset = 4;
  } else if (len === 127) {
    if (buf.length < 10) return null;
    len = Number(buf.readBigUInt64BE(2));
    offset = 10;
  }
  if (buf.length < offset + len) return null;
  return { opcode: b0 & 0x0f, payload: buf.subarray(offset, offset + len), consumed: offset + len };
}

interface WsHandlerState {
  socket: Duplex;
  messages: SyncMessage[];
  rx: Buffer;
  closeCode: number | null;
  closeWaiters: ((code: number) => void)[];
}

function emitWsClose(state: WsHandlerState, code: number): void {
  if (state.closeCode !== null) return;
  state.closeCode = code;
  while (state.closeWaiters.length > 0) state.closeWaiters.shift()?.(code);
}

function handleWsFrame(state: WsHandlerState, opcode: number, payload: Buffer): void {
  if (opcode === 0x9) {
    state.socket.write(encodeWsFrame(0x0a, payload));
    return;
  }
  if (opcode === 0x8) {
    emitWsClose(state, payload.length >= 2 ? payload.readUInt16BE(0) : 1005);
    state.socket.end();
    return;
  }
  if (opcode !== 0x1) return;
  const raw = asRecord(parseJsonUnknown(payload.toString("utf8"), "WS SyncServerMsg"), "SyncServerMsg");
  if (isString(raw.type)) state.messages.push({ type: raw.type, raw });
}

function pumpWsFrames(state: WsHandlerState): void {
  let frame = decodeOneFrame(state.rx);
  while (frame) {
    state.rx = state.rx.subarray(frame.consumed);
    handleWsFrame(state, frame.opcode, frame.payload);
    frame = decodeOneFrame(state.rx);
  }
}

function attachSocketHandlers(socket: Duplex, initialHead: Buffer): BoardWsClient {
  const state: WsHandlerState = { socket, messages: [], rx: initialHead, closeCode: null, closeWaiters: [] };
  socket.on("data", (chunk: Buffer) => {
    state.rx = Buffer.concat([state.rx, chunk]);
    pumpWsFrames(state);
  });
  socket.on("close", () => emitWsClose(state, state.closeCode ?? 1006));
  pumpWsFrames(state);

  return {
    messages: state.messages,
    get closeCode() {
      return state.closeCode;
    },
    sendJson: (payload: Record<string, unknown>) => {
      socket.write(encodeWsFrame(0x1, Buffer.from(JSON.stringify(payload), "utf8")));
    },
    waitForMsg: async (pred: (m: SyncMessage) => boolean, timeoutMs = 6000) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const hit = state.messages.find(pred);
        if (hit) return hit;
        await delay(30);
      }
      throw new Error(`Timed out waiting for WS message; seen=${state.messages.map((m) => m.type).join(",")}`);
    },
    waitForClose: (timeoutMs = 6000) => {
      if (state.closeCode !== null) return Promise.resolve(state.closeCode);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Timed out waiting for WS close")), timeoutMs);
        state.closeWaiters.push((code) => {
          clearTimeout(timer);
          resolve(code);
        });
      });
    },
    close: () => socket.destroy(),
  };
}

export function openRawBoardWs(
  baseUrl: string,
  boardId: string,
  headers: Record<string, string> = {},
): Promise<BoardWsClient> {
  const url = new URL(`/ws/board/${encodeURIComponent(boardId)}`, baseUrl);
  const key = randomBytes(16).toString("base64");
  const expectedAccept = createHash("sha1").update(`${key}${WS_GUID}`).digest("base64");

  return new Promise((resolve, reject) => {
    const req = httpRequest({
      hostname: url.hostname,
      port: Number(url.port),
      path: url.pathname,
      method: "GET",
      headers: {
        Connection: "Upgrade",
        Upgrade: "websocket",
        "Sec-WebSocket-Version": "13",
        "Sec-WebSocket-Key": key,
        ...headers,
      },
    });
    req.on("upgrade", (res, socket, head) => {
      if (res.headers["sec-websocket-accept"] !== expectedAccept) {
        socket.destroy();
        reject(new Error("Invalid Sec-WebSocket-Accept header"));
        return;
      }
      resolve(attachSocketHandlers(socket, head));
    });
    req.on("response", (res) => {
      res.resume();
      reject(new WsUpgradeError(res.statusCode ?? 0, `WS upgrade rejected with HTTP ${res.statusCode ?? 0}`));
    });
    req.on("error", reject);
    req.end();
  });
}

export async function connectAndHello(opts: {
  baseUrl: string;
  boardId: string;
  clientId: string;
  displayName?: string;
  isAgent?: boolean;
  headers?: Record<string, string>;
}): Promise<{ client: BoardWsClient; snapshot: Record<string, unknown> }> {
  const client = await openRawBoardWs(opts.baseUrl, opts.boardId, opts.headers);
  client.sendJson({
    type: "hello",
    board_id: opts.boardId,
    client_id: opts.clientId,
    last_seen_seq: 0,
    display_name: opts.displayName ?? opts.clientId,
    is_agent: opts.isAgent ?? false,
  });
  const snap = await client.waitForMsg((m) => m.type === "snapshot");
  return { client, snapshot: isRecord(snap.raw) ? snap.raw : {} };
}

export function makeGuestHeaders(opts: {
  originSecret: string;
  boardId: string;
  role: "view" | "edit";
  jti: string;
  exp: number;
  nickname?: string;
}): Record<string, string> {
  return {
    "x-canvas-origin-secret": opts.originSecret,
    "x-canvas-guest": "1",
    "x-canvas-board-id": opts.boardId,
    "x-canvas-role": opts.role,
    "x-canvas-share-jti": opts.jti,
    "x-canvas-share-exp": String(opts.exp),
    ...(opts.nickname ? { "x-canvas-nickname": opts.nickname } : {}),
  };
}

export function extractSnapshotNodeIds(snapshot: Record<string, unknown>): string[] {
  const nodes = Array.isArray(snapshot.nodes) ? snapshot.nodes : [];
  const ids: string[] = [];
  for (const n of nodes) {
    if (isRecord(n) && isString(n.id)) ids.push(n.id);
  }
  return ids;
}

export function extractServerSeq(msg: Record<string, unknown>): number {
  return isNumber(msg.server_seq) ? msg.server_seq : 0;
}
