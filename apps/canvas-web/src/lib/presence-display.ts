import type { ClientKind, PeerCursor } from "#lib/wasm/types";

export const MAX_VISIBLE_PRESENCE_AVATARS = 4;

/** Resolve canonical device/client kind for a remote peer, preserving legacy fallback. */
export function resolvePeerKind(peer: Pick<PeerCursor, "client_kind" | "is_agent">): ClientKind {
  if (peer.client_kind) return peer.client_kind;
  return peer.is_agent ? "agent" : "web";
}

/** Deterministic OKLCH accent fill shared across canvas cursors and top-bar presence bubbles. */
export function peerAvatarColor(hue: number): string {
  return `oklch(0.55 0.15 ${hue})`;
}

/** Extract a single crisp uppercase initial for a peer avatar bubble, or null if none exists. */
export function peerInitial(displayName: string): string | null {
  const match = displayName.trim().match(/[\p{L}\p{N}]/u);
  return match ? match[0].toUpperCase() : null;
}

const PEER_KIND_COPY_IDS: Record<ClientKind, string> = {
  ipad: "presence.kind_ipad",
  desktop: "presence.kind_desktop",
  agent: "presence.kind_agent",
  guest: "presence.kind_guest",
  web: "presence.kind_web",
};

/** Canonical `copy/catalog.toml` key for a peer's device/client kind badge. */
export function peerKindCopyId(kind: ClientKind): string {
  return PEER_KIND_COPY_IDS[kind];
}

/** Suppress redundant device badge when a peer's display name is already identical to its kind label. */
export function shouldShowPeerKindBadge(displayName: string, kindLabel: string): boolean {
  const a = displayName.trim().toLowerCase();
  const b = kindLabel.trim().toLowerCase();
  return b.length > 0 && a !== b;
}

/**
 * Partition connected peers into visible avatar bubbles and `+N` overflow peers.
 * Keeps total circular slots `<= maxVisible` without wasting a slot on `+1`.
 */
export function partitionPresencePeers<T>(
  peers: readonly T[],
  maxVisible = MAX_VISIBLE_PRESENCE_AVATARS,
): {
  visible: T[];
  overflow: T[];
} {
  const limit = Math.max(1, Math.floor(maxVisible));
  if (peers.length <= limit) {
    return { visible: [...peers], overflow: [] };
  }
  const keep = Math.max(1, limit - 1);
  return {
    visible: peers.slice(0, keep),
    overflow: peers.slice(keep),
  };
}
