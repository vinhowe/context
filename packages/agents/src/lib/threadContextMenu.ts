import { copy, type CopyRef } from "./copy";
import type { SidebarThreadEntry } from "./sidebarSections";

export type ThreadMenuActionId = "rename" | "archive" | "unarchive" | "copyBranch" | "copyId" | "delete";

export type ThreadMenuIcon = "pencil" | "archive" | "archive-restore" | "git-branch" | "hash" | "trash";

export interface ThreadMenuItem {
  readonly id: ThreadMenuActionId;
  readonly label: CopyRef;
  readonly confirmLabel?: CopyRef;
  readonly icon: ThreadMenuIcon;
  readonly destructive?: boolean;
  readonly separatorBefore?: boolean;
}

export interface Point {
  readonly x: number;
  readonly y: number;
}

export interface Size {
  readonly width: number;
  readonly height: number;
}

/** Builds the right-click context menu items for an active or archived sidebar thread. */
export function buildThreadMenuItems(entry: SidebarThreadEntry): readonly ThreadMenuItem[] {
  const hasBranch = Boolean(entry.thread.branch);
  return [
    { id: "rename", label: copy("agents.sidebar.menu_rename"), icon: "pencil" },
    entry.archived
      ? { id: "unarchive", label: copy("agents.sidebar.menu_restore"), icon: "archive-restore" }
      : { id: "archive", label: copy("agents.sidebar.menu_archive"), icon: "archive" },
    ...(hasBranch
      ? [
          {
            id: "copyBranch" as const,
            label: copy("agents.sidebar.menu_copy_branch"),
            icon: "git-branch" as const,
            separatorBefore: true,
          },
        ]
      : []),
    {
      id: "copyId",
      label: copy("agents.sidebar.menu_copy_id"),
      icon: "hash",
      separatorBefore: !hasBranch,
    },
    {
      id: "delete",
      label: copy("agents.sidebar.menu_delete"),
      confirmLabel: copy("agents.sidebar.menu_delete_confirm"),
      icon: "trash",
      destructive: true,
      separatorBefore: true,
    },
  ];
}

/** Clamps a floating context menu inside the viewport, flipping toward the opposite side if needed. */
export function clampMenuPosition(anchor: Point, menu: Size, viewport: Size, margin = 8): Point {
  const maxX = Math.max(margin, viewport.width - menu.width - margin);
  const maxY = Math.max(margin, viewport.height - menu.height - margin);
  const rawX = anchor.x + menu.width + margin > viewport.width ? anchor.x - menu.width : anchor.x;
  const rawY = anchor.y + menu.height + margin > viewport.height ? anchor.y - menu.height : anchor.y;
  return {
    x: Math.max(margin, Math.min(maxX, rawX)),
    y: Math.max(margin, Math.min(maxY, rawY)),
  };
}

/** Returns the trimmed title if non-empty and changed from `current`, otherwise null. */
export function normalizeThreadTitle(draft: string, current: string): string | null {
  const trimmed = draft.trim();
  if (!trimmed || trimmed === current.trim()) return null;
  return trimmed;
}

/** Wraps a menu highlight index cleanly across `length` items. */
export function stepMenuIndex(current: number, length: number, delta: number): number {
  if (length <= 0) return 0;
  return (((current + delta) % length) + length) % length;
}

export type MenuKeyIntent = "close" | "next" | "prev" | "first" | "last" | "activate" | null;

const PLAIN_MENU_KEYS: Readonly<Record<string, MenuKeyIntent>> = {
  Escape: "close",
  ArrowDown: "next",
  j: "next",
  ArrowUp: "prev",
  k: "prev",
  Home: "first",
  End: "last",
  Enter: "activate",
  " ": "activate",
};

/** Maps a keyboard event inside the open context menu to its menu navigation intent. */
export function menuKeyIntent(event: {
  readonly key: string;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly metaKey: boolean;
}): MenuKeyIntent {
  if (event.altKey || event.metaKey) return null;
  if (event.ctrlKey) {
    if (event.key === "n") return "next";
    if (event.key === "p") return "prev";
    return null;
  }
  return PLAIN_MENU_KEYS[event.key] ?? null;
}
