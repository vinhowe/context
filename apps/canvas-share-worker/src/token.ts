type ShareRole = "view" | "edit";

export interface ShareClaims {
  v: 1 | 2;
  b: string;
  r: ShareRole;
  mcp?: boolean;
  iat: number;
  exp: number;
  jti: string;
  kid?: string;
  n?: string;
}

export interface TokenKvStore {
  get(key: string): Promise<string | null>;
}

const BOARD_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
export const OPAQUE_V2_PREFIX = "ctx_s2_";
const OPAQUE_V2_TOKEN_RE = /^ctx_s2_[A-Za-z0-9_-]{43}$/;
const MAX_TOKEN_LEN = 4096;
const ED25519_PUBKEY_LEN = 32;
const ED25519_SIG_LEN = 64;
const MAX_CLOCK_SKEW_SECS = 300;
const MAX_NICKNAME_LEN = 48;
export const SHARE_COOKIE_NAME = "__Host-context_share";

// ASN.1 PKCS#8 DER prefix for a raw 32-byte Ed25519 private seed (used by test helper only).
const ED25519_PKCS8_PREFIX = new Uint8Array([
  0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20,
]);

const encoder = new TextEncoder();
const decoder = new TextDecoder();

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

export function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlDecode(input: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(input)) return null;
  const padLen = (4 - (input.length % 4)) % 4;
  const padded = input.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat(padLen);
  try {
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

function parsePublicKeysMap(keysJson: string): Record<string, Uint8Array> | null {
  try {
    const parsed: unknown = JSON.parse(keysJson);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
    const out: Record<string, Uint8Array> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v !== "string") continue;
      const decoded = base64UrlDecode(v);
      if (decoded?.length === ED25519_PUBKEY_LEN) out[k] = decoded;
    }
    return out;
  } catch {
    return null;
  }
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

function parseIdentifiers(
  rec: Record<string, unknown>,
  requireKid: boolean,
): { b: string; jti: string; kid?: string } | null {
  if (typeof rec.b !== "string" || !isValidBoardId(rec.b)) return null;
  if (typeof rec.jti !== "string" || !isValidBoardId(rec.jti)) return null;
  if (requireKid) {
    if (typeof rec.kid !== "string" || rec.kid.length === 0 || rec.kid.length > 32) return null;
    return { b: rec.b, jti: rec.jti, kid: rec.kid };
  }
  return { b: rec.b, jti: rec.jti };
}

function buildClaimsRecord(rec: Record<string, unknown>, expectedVersion: 1 | 2, nowSecs: number): ShareClaims | null {
  const role = parseRole(rec.r);
  const timing = parseTiming(rec, nowSecs);
  const ids = parseIdentifiers(rec, expectedVersion === 1);
  if (!role || !timing || !ids) return null;
  const nickname = sanitizeNickname(rec.n);
  const mcp = expectedVersion === 2 && rec.mcp === true;
  return {
    v: expectedVersion,
    r: role,
    ...(mcp ? { mcp: true } : {}),
    ...ids,
    ...timing,
    ...(nickname ? { n: nickname } : {}),
  };
}

function parseClaims(raw: unknown, nowSecs: number, expectedVersion: 1 | 2): ShareClaims | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  if (rec.v !== expectedVersion) return null;
  return buildClaimsRecord(rec, expectedVersion, nowSecs);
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
    return parseClaims(parsed, nowSecs, 2);
  } catch {
    return null;
  }
}

interface DecodedTokenParts {
  payloadB64: string;
  sigBytes: Uint8Array;
  payload: unknown;
}

function decodeTokenParts(token: string): DecodedTokenParts | null {
  if (token.length === 0 || token.length > MAX_TOKEN_LEN) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64) return null;
  const payloadBytes = base64UrlDecode(payloadB64);
  const sigBytes = base64UrlDecode(sigB64);
  if (!payloadBytes || sigBytes?.length !== ED25519_SIG_LEN) return null;
  try {
    return { payloadB64, sigBytes, payload: JSON.parse(decoder.decode(payloadBytes)) };
  } catch {
    return null;
  }
}

/** Verify an asymmetric Ed25519 guest share token using only public keys (private key stays on Neutron). */
export async function verifyShareToken(
  token: string,
  verifyKeysJson: string,
  nowSecs = Math.floor(Date.now() / 1000),
): Promise<ShareClaims | null> {
  const decoded = decodeTokenParts(token);
  if (!decoded) return null;
  const claims = parseClaims(decoded.payload, nowSecs, 1);
  if (!claims?.kid) return null;
  const pubKeyBytes = parsePublicKeysMap(verifyKeysJson)?.[claims.kid];
  if (!pubKeyBytes) return null;

  try {
    const cryptoKey = await crypto.subtle.importKey("raw", new Uint8Array(pubKeyBytes), { name: "Ed25519" }, false, [
      "verify",
    ]);
    const ok = await crypto.subtle.verify(
      { name: "Ed25519" },
      cryptoKey,
      new Uint8Array(decoded.sigBytes),
      encoder.encode(decoded.payloadB64),
    );
    return ok ? claims : null;
  } catch {
    return null;
  }
}

/** Sign `ShareClaims` with a raw 32-byte Ed25519 seed (base64url) — used by unit tests. */
export async function signShareTokenFromSeed(claims: ShareClaims, seedB64: string): Promise<string> {
  const seed = base64UrlDecode(seedB64);
  if (seed?.length !== ED25519_PUBKEY_LEN) throw new Error("Ed25519 seed must be 32 bytes");
  const pkcs8 = new Uint8Array(ED25519_PKCS8_PREFIX.length + seed.length);
  pkcs8.set(ED25519_PKCS8_PREFIX, 0);
  pkcs8.set(seed, ED25519_PKCS8_PREFIX.length);
  const privateKey = await crypto.subtle.importKey("pkcs8", pkcs8, { name: "Ed25519" }, false, ["sign"]);
  const payloadB64 = base64UrlEncode(encoder.encode(JSON.stringify(claims)));
  const sigBuf = await crypto.subtle.sign({ name: "Ed25519" }, privateKey, encoder.encode(payloadB64));
  return `${payloadB64}.${base64UrlEncode(new Uint8Array(sigBuf))}`;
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
