import { readBoardIdFromUrl } from "./board-session-url.ts";
import { canvasApiUrl, getCanvasHostConfig } from "./host-config.ts";

export type ShareRole = "view" | "edit";
export type GuestAuthError = "expired" | "revoked";

interface GuestSession {
  guest: true;
  boardId: string;
  role: ShareRole;
  mcp: boolean;
  exp: number;
  nickname: string | null;
}

export interface GuestMcpConfig {
  mcp_url: string;
  token: string;
  board_id: string;
  role: ShareRole;
  exp: number;
}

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

export interface ShareLinkItem {
  jti: string;
  board_id: string;
  role: ShareRole;
  mcp?: boolean | undefined;
  nickname: string | null;
  iat: number;
  exp: number;
  url?: string | undefined;
}

export interface ListSharesResponse {
  configured: boolean;
  share_origin: string;
  links: ShareLinkItem[];
}

export interface CreateShareRequest {
  board_id: string;
  role: ShareRole;
  mcp?: boolean | undefined;
  ttl_secs: number;
  nickname?: string;
}

export interface CreateShareResponse {
  url: string;
  token?: string | undefined;
  mcp?: boolean | undefined;
  mcp_url?: string | null | undefined;
  jti: string;
  board_id: string;
  role: ShareRole;
  nickname: string | null;
  iat: number;
  exp: number;
}

interface SessionPayload {
  guest?: unknown;
  board_id?: unknown;
  role?: unknown;
  mcp?: unknown;
  exp?: unknown;
  nickname?: unknown;
}

function parseGuestSession(raw: unknown): GuestSession | null {
  if (typeof raw !== "object" || raw === null) return null;
  const p = raw as SessionPayload;
  if (p.guest !== true || typeof p.board_id !== "string") return null;
  if (p.role !== "view" && p.role !== "edit") return null;
  if (typeof p.exp !== "number") return null;
  return {
    guest: true,
    boardId: p.board_id,
    role: p.role,
    mcp: p.mcp === true,
    exp: p.exp,
    nickname: typeof p.nickname === "string" && p.nickname.trim() ? p.nickname.trim() : null,
  };
}

/** Resolve owner vs guest session, pinning boardId and readOnly mode before WASM boot. */
export async function resolveBootSession(): Promise<ResolvedBootSession> {
  const host = getCanvasHostConfig();
  const fallbackBoard = readBoardIdFromUrl();
  if (!host.syncUrl) {
    return {
      boardId: fallbackBoard,
      isGuest: false,
      readOnly: false,
      mcpAllowed: false,
      nickname: null,
      guestError: null,
    };
  }
  try {
    const res = await fetch(canvasApiUrl("/api/session"), {
      cache: "no-store",
      headers: { Accept: "application/json" },
    });
    if (res.ok) {
      const session = parseGuestSession(await res.json());
      if (session) {
        return {
          boardId: session.boardId,
          isGuest: true,
          readOnly: session.role === "view",
          mcpAllowed: session.mcp,
          nickname: session.nickname,
          guestError: null,
        };
      }
    }
    if (res.status === 401 || res.status === 403) {
      return {
        boardId: fallbackBoard,
        isGuest: true,
        readOnly: true,
        mcpAllowed: false,
        nickname: null,
        guestError: "expired",
      };
    }
  } catch {
    // Owner origin (Tailscale/localhost) or offline: fall back to owner mode.
  }
  return {
    boardId: fallbackBoard,
    isGuest: false,
    readOnly: false,
    mcpAllowed: false,
    nickname: null,
    guestError: null,
  };
}

/** Fetch the guest's board-scoped MCP URL and Bearer token on demand from the edge session endpoint. */
export async function fetchGuestMcpConfig(): Promise<GuestMcpConfig> {
  const res = await fetch(canvasApiUrl("/api/session/mcp"), {
    method: "POST",
    credentials: "same-origin",
    cache: "no-store",
    headers: { Accept: "application/json" },
  });
  if (!res.ok) {
    throw new Error(`Could not load agent setup (${res.status})`);
  }
  const raw: unknown = await res.json();
  if (typeof raw !== "object" || raw === null) throw new Error("Invalid agent setup payload");
  const r = raw as Record<string, unknown>;
  if (
    typeof r.mcp_url !== "string" ||
    typeof r.token !== "string" ||
    typeof r.board_id !== "string" ||
    (r.role !== "view" && r.role !== "edit") ||
    typeof r.exp !== "number"
  ) {
    throw new Error("Invalid agent setup payload");
  }
  return { mcp_url: r.mcp_url, token: r.token, board_id: r.board_id, role: r.role, exp: r.exp };
}

/** Fetch active share links for `boardId` from the owner server. */
export async function listShareLinks(boardId: string): Promise<ListSharesResponse> {
  const res = await fetch(canvasApiUrl(`/api/share?board_id=${encodeURIComponent(boardId)}`), {
    cache: "no-store",
    headers: { Accept: "application/json" },
  });
  if (!res.ok) {
    throw new Error(`Could not load share links (${res.status})`);
  }
  return (await res.json()) as ListSharesResponse;
}

/** Mint a new expiring HMAC share link on the owner server. */
export async function createShareLink(req: CreateShareRequest): Promise<CreateShareResponse> {
  const res = await fetch(canvasApiUrl("/api/share"), {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(req),
  });
  if (!res.ok) {
    const errBody = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(errBody?.error ?? `Could not create share link (${res.status})`);
  }
  return (await res.json()) as CreateShareResponse;
}

/** Revoke either a single link (`jti`) or all links for a board (`revoke_all`). */
export async function revokeShareLink(body: { jti?: string; board_id?: string; revoke_all?: boolean }): Promise<void> {
  const res = await fetch(canvasApiUrl("/api/share/revoke"), {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    throw new Error(`Could not revoke link (${res.status})`);
  }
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
          headers: {
            Authorization: `Bearer ${token}`,
          },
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
