import { readBoardIdFromUrl } from "./board-session.ts";
import { asRecord, type DecodedObject, decodeObject, parseArray, requestJson } from "./boards-api.ts";
import { canvasApiUrl, getCanvasHostConfig } from "./host-config.ts";

export type ShareRole = "view" | "edit";
export type GuestAuthError = "expired" | "revoked";

export interface ResolvedBootSession {
  boardId: string;
  isGuest: boolean;
  readOnly: boolean;
  mcpAllowed?: boolean | undefined;
  nickname: string | null;
  guestError: GuestAuthError | null;
}

export const DEFAULT_BOOT_SESSION: ResolvedBootSession = {
  boardId: "home",
  isGuest: false,
  readOnly: false,
  mcpAllowed: false,
  nickname: null,
  guestError: null,
};

export interface CreateShareRequest {
  board_id: string;
  role: ShareRole;
  mcp?: boolean | undefined;
  ttl_secs: number;
  nickname?: string;
}

const GUEST_MCP_SPEC = {
  mcp_url: "string",
  token: "string",
  board_id: "string",
  role: "role",
  exp: "number",
} as const;

const SHARE_LINK_SPEC = {
  jti: "string",
  board_id: "string",
  role: "role",
  mcp: "boolean?",
  nickname: "string|null",
  iat: "number",
  exp: "number",
  url: "string?",
} as const;

const CREATE_SHARE_SPEC = {
  ...SHARE_LINK_SPEC,
  url: "string",
  token: "string?",
  mcp_url: "string|null?",
} as const;

const SHARE_LIST_META_SPEC = {
  configured: "boolean",
  share_origin: "string",
} as const;

export type GuestMcpConfig = DecodedObject<typeof GUEST_MCP_SPEC>;
export type ShareLinkItem = DecodedObject<typeof SHARE_LINK_SPEC>;
export type CreateShareResponse = DecodedObject<typeof CREATE_SHARE_SPEC>;
export type ListSharesResponse = DecodedObject<typeof SHARE_LIST_META_SPEC> & { links: ShareLinkItem[] };

function parseGuestSession(raw: unknown): ResolvedBootSession | null {
  try {
    const rec = asRecord(raw, "session");
    if (rec.guest !== true) return null;
    const p = decodeObject(rec, "session", {
      board_id: "string",
      role: "role",
      exp: "number",
      mcp: "boolean?",
      nickname: "string|null",
    } as const);
    const nick = p.nickname?.trim();
    return {
      boardId: p.board_id,
      isGuest: true,
      readOnly: p.role === "view",
      mcpAllowed: p.mcp === true,
      nickname: nick && nick.length > 0 ? nick : null,
      guestError: null,
    };
  } catch {
    return null;
  }
}

/** Resolve owner vs guest session, pinning boardId and readOnly mode before WASM boot. */
export async function resolveBootSession(): Promise<ResolvedBootSession> {
  const fallbackBoard = readBoardIdFromUrl();
  const ownerFallback: ResolvedBootSession = { ...DEFAULT_BOOT_SESSION, boardId: fallbackBoard };
  if (!getCanvasHostConfig().syncUrl) return ownerFallback;
  try {
    const res = await fetch(canvasApiUrl("/api/session"), {
      cache: "no-store",
      headers: { Accept: "application/json" },
    });
    if (res.ok) {
      const session = parseGuestSession((await res.json()) as unknown);
      if (session) return session;
    }
    if (res.status === 401 || res.status === 403) {
      return { ...ownerFallback, isGuest: true, readOnly: true, guestError: "expired" };
    }
  } catch {
    // Owner origin (Tailscale/localhost) or offline: fall back to owner mode.
  }
  return ownerFallback;
}

/** Fetch the guest's board-scoped MCP URL and Bearer token on demand from the edge session endpoint. */
export async function fetchGuestMcpConfig(): Promise<GuestMcpConfig> {
  const raw = await requestJson(
    "/api/session/mcp",
    { method: "POST", credentials: "same-origin" },
    "Could not load agent setup",
  );
  return decodeObject(raw, "agent setup", GUEST_MCP_SPEC);
}

/** Fetch active share links for `boardId` from the owner server. */
export async function listShareLinks(boardId: string): Promise<ListSharesResponse> {
  const rec = asRecord(
    await requestJson(`/api/share?board_id=${encodeURIComponent(boardId)}`, undefined, "Could not load share links"),
    "share_list",
  );
  return {
    ...decodeObject(rec, "share_list", SHARE_LIST_META_SPEC),
    links: parseArray(rec.links, "share_links", (item) => decodeObject(item, "share_link", SHARE_LINK_SPEC)),
  };
}

/** Mint a new expiring HMAC share link on the owner server. */
export async function createShareLink(req: CreateShareRequest): Promise<CreateShareResponse> {
  const raw = await requestJson(
    "/api/share",
    { method: "POST", body: JSON.stringify(req) },
    "Could not create share link",
  );
  return decodeObject(raw, "share_link", CREATE_SHARE_SPEC);
}

/** Revoke either a single link (`jti`) or all links for a board (`revoke_all`). */
export async function revokeShareLink(body: { jti?: string; board_id?: string; revoke_all?: boolean }): Promise<void> {
  await requestJson(
    "/api/share/revoke",
    { method: "POST", body: JSON.stringify(body) },
    "Could not revoke link",
    false,
  );
}

/** Format a plain-English prompt a guest can paste straight into an AI agent chat. */
export function formatGuestMcpPrompt(mcpUrl: string, token: string, role: ShareRole): string {
  const capability =
    role === "edit"
      ? "inspect the board, edit cards and nodes, and create or update HTML widgets"
      : "inspect the board and view its contents";
  return [
    `Connect to this Context canvas board using Streamable HTTP MCP and ${capability}.`,
    "",
    `MCP URL: ${mcpUrl}`,
    `Header: Authorization: Bearer ${token}`,
  ].join("\n");
}

/** Format a one-line Claude Code CLI command to register this board's MCP server. */
export function formatGuestMcpCliCommand(mcpUrl: string, token: string): string {
  return `claude mcp add --transport http context-canvas "${mcpUrl}" --header "Authorization: Bearer ${token}"`;
}

/** Format a ready-to-paste MCP client JSON snippet for a board-scoped guest share token. */
export function formatGuestMcpSnippet(mcpUrl: string, token: string): string {
  return JSON.stringify(
    {
      mcpServers: {
        "context-canvas": {
          url: mcpUrl,
          headers: { Authorization: `Bearer ${token}` },
        },
      },
    },
    null,
    2,
  );
}

/** Derive an MCP client JSON snippet from a persisted share URL (`https://<origin>/s/<token>`). */
export function mcpSnippetFromShareUrl(shareUrl: string): string | undefined {
  try {
    const parsed = new URL(shareUrl);
    if (!parsed.pathname.startsWith("/s/")) return undefined;
    const token = decodeURIComponent(parsed.pathname.slice(3));
    if (!token) return undefined;
    return formatGuestMcpSnippet(`${parsed.origin}/mcp`, token);
  } catch {
    return undefined;
  }
}

/** Format a compact relative expiry string (e.g. `7d left`, `5h left`). */
export function formatExpiryRemaining(expUnixSecs: number): string {
  const diff = Math.max(0, expUnixSecs - Math.floor(Date.now() / 1000));
  if (diff >= 86_400) return `${Math.ceil(diff / 86_400)}d left`;
  if (diff >= 3_600) return `${Math.ceil(diff / 3_600)}h left`;
  return `${Math.max(1, Math.ceil(diff / 60))}m left`;
}
