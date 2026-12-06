type ShareRole = "view" | "edit";

export interface ShareClaims {
  v: 2;
  b: string;
  r: ShareRole;
  mcp?: boolean;
  iat: number;
  exp: number;
  jti: string;
  n?: string;
}

export interface TokenKvStore {
  get(key: string): Promise<string | null>;
}

const BOARD_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
export const OPAQUE_V2_PREFIX = "ctx_s2_";
const OPAQUE_V2_TOKEN_RE = /^ctx_s2_[A-Za-z0-9_-]{43}$/;
const MAX_CLOCK_SKEW_SECS = 300;
const MAX_NICKNAME_LEN = 48;
export const SHARE_COOKIE_NAME = "__Host-context_share";

const encoder = new TextEncoder();

export function isValidBoardId(id: string): boolean {
  return BOARD_ID_RE.test(id);
}

function sanitizeNickname(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  let out = "";
  for (const ch of raw.trim()) {
    const code = ch.charCodeAt(0);
    if (code >= 0x20 && code !== 0x7f) out += ch;
    if (out.length >= MAX_NICKNAME_LEN) break;
  }
  const trimmed = out.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function parseRole(raw: unknown): ShareRole | null {
  return raw === "view" || raw === "edit" ? raw : null;
}

function parseTiming(rec: Record<string, unknown>, nowSecs: number): { iat: number; exp: number } | null {
  if (typeof rec.iat !== "number" || typeof rec.exp !== "number") return null;
  if (!Number.isFinite(rec.iat) || !Number.isFinite(rec.exp)) return null;
  if (rec.exp <= nowSecs || rec.iat > nowSecs + MAX_CLOCK_SKEW_SECS) return null;
  return { iat: Math.floor(rec.iat), exp: Math.floor(rec.exp) };
}

function parseIds(rec: Record<string, unknown>): { b: string; jti: string } | null {
  if (typeof rec.b !== "string" || !isValidBoardId(rec.b)) return null;
  if (typeof rec.jti !== "string" || !isValidBoardId(rec.jti)) return null;
  return { b: rec.b, jti: rec.jti };
}

function parseClaims(raw: unknown, nowSecs: number): ShareClaims | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  if (rec.v !== 2) return null;
  const role = parseRole(rec.r);
  const timing = parseTiming(rec, nowSecs);
  const ids = parseIds(rec);
  if (!role || !timing || !ids) return null;
  const nickname = sanitizeNickname(rec.n);
  return {
    v: 2,
    r: role,
    ...(rec.mcp === true ? { mcp: true } : {}),
    ...ids,
    ...timing,
    ...(nickname ? { n: nickname } : {}),
  };
}

/** Compute lowercase hex SHA-256 of an ASCII token string using WebCrypto. */
export async function sha256Hex(input: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(input)));
  let hex = "";
  for (const byte of digest) hex += byte.toString(16).padStart(2, "0");
  return hex;
}

/** Verify an opaque 256-bit post-quantum (`ctx_s2_...`) share token against its SHA-256 KV record. */
export async function verifyOpaqueV2Token(
  token: string,
  kv: TokenKvStore,
  nowSecs = Math.floor(Date.now() / 1000),
): Promise<ShareClaims | null> {
  if (!OPAQUE_V2_TOKEN_RE.test(token)) return null;
  try {
    const hash = await sha256Hex(token);
    const raw = await kv.get(`tok:${hash}`);
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    return parseClaims(parsed, nowSecs);
  } catch {
    return null;
  }
}

export function readShareCookie(cookieHeader: string | null): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    const name = part.slice(0, eq).trim();
    if (name === SHARE_COOKIE_NAME) {
      const value = part.slice(eq + 1).trim();
      return value.length > 0 ? value : null;
    }
  }
  return null;
}

export function buildShareCookie(token: string, maxAgeSecs: number): string {
  const clamped = Math.max(0, Math.floor(maxAgeSecs));
  return `${SHARE_COOKIE_NAME}=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${clamped}`;
}

export function clearShareCookie(): string {
  return `${SHARE_COOKIE_NAME}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`;
}
