import type { PillAnchor, PillOffset } from "./feedback.svelte";

export interface PillCoords {
  x: number;
  y: number;
}

const MARGIN = 8;

export function clampPillCoords(el: HTMLElement | undefined, x: number, y: number): PillCoords {
  const w = el?.offsetWidth ?? 36;
  const h = el?.offsetHeight ?? 36;
  return {
    x: Math.max(MARGIN, Math.min(window.innerWidth - w - MARGIN, x)),
    y: Math.max(MARGIN, Math.min(window.innerHeight - h - MARGIN, y)),
  };
}

export function loadPillCoords(storageKey: string, el: HTMLElement | undefined): PillCoords | null {
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || !("x" in parsed) || !("y" in parsed)) return null;
    if (typeof parsed.x === "number" && typeof parsed.y === "number") {
      return clampPillCoords(el, parsed.x, parsed.y);
    }
  } catch {
    return null;
  }
  return null;
}

export function savePillCoords(storageKey: string, pos: PillCoords | null): void {
  try {
    if (pos) localStorage.setItem(storageKey, JSON.stringify(pos));
    else localStorage.removeItem(storageKey);
  } catch {
    // Ignore storage failures in restricted contexts.
  }
}

export function buildPillStyle(pos: PillCoords | null, anchor: PillAnchor, offset?: PillOffset): string {
  if (pos) return `left: ${pos.x}px; top: ${pos.y}px; right: auto; bottom: auto;`;
  const ox = offset?.x ?? 16;
  const oy = offset?.y ?? 16;
  const xProp = anchor.endsWith("left") ? `left: ${ox}px;` : `right: ${ox}px;`;
  const yProp = anchor.startsWith("top") ? `top: ${oy}px;` : `bottom: ${oy}px;`;
  return `${xProp} ${yProp}`;
}
