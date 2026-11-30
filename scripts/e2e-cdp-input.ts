import { setTimeout as delay } from "node:timers/promises";
import { asArray, asRecord, type CdpSession, isNumber, isString, type RectBox, type TouchPoint } from "./e2e-types.ts";

/** CDP Input.dispatch* modifier bitmask (differs from Rust MOD_PRIMARY=1, MOD_SHIFT=2, MOD_ALT=4). */
export const CDP_MOD = {
  NONE: 0,
  ALT: 1,
  CTRL: 2,
  META: 4,
  SHIFT: 8,
} as const;

/** Rust engine bitmask constants for mods: u8. */
export const RUST_MOD = {
  PRIMARY: 1,
  SHIFT: 2,
  ALT: 4,
} as const;

export function rustModsToCdp(rustMods: number): number {
  let cdp = 0;
  if ((rustMods & RUST_MOD.PRIMARY) !== 0) cdp |= CDP_MOD.CTRL;
  if ((rustMods & RUST_MOD.SHIFT) !== 0) cdp |= CDP_MOD.SHIFT;
  if ((rustMods & RUST_MOD.ALT) !== 0) cdp |= CDP_MOD.ALT;
  return cdp;
}

export async function clickAt(cdp: CdpSession, x: number, y: number, modifiers = 0): Promise<void> {
  await cdp.send("Input.dispatchMouseEvent", {
    type: "mousePressed",
    x,
    y,
    button: "left",
    clickCount: 1,
    modifiers,
  });
  await cdp.send("Input.dispatchMouseEvent", {
    type: "mouseReleased",
    x,
    y,
    button: "left",
    clickCount: 1,
    modifiers,
  });
  await delay(80);
}

export async function dblClickCanvas(cdp: CdpSession, x: number, y: number, modifiers = 0): Promise<void> {
  await cdp.evalJson<boolean>(
    `(() => {
      const c = document.querySelector("canvas");
      if (!c) return false;
      c.dispatchEvent(new MouseEvent("dblclick", {
        bubbles: true,
        clientX: ${x},
        clientY: ${y},
        ctrlKey: ${(modifiers & CDP_MOD.CTRL) !== 0},
        shiftKey: ${(modifiers & CDP_MOD.SHIFT) !== 0},
        altKey: ${(modifiers & CDP_MOD.ALT) !== 0},
      }));
      return true;
    })()`,
  );
  await delay(100);
}

export async function dragMouse(
  cdp: CdpSession,
  points: readonly { x: number; y: number }[],
  modifiers = 0,
): Promise<void> {
  const first = points[0];
  const last = points[points.length - 1];
  if (!first || !last) return;
  await cdp.send("Input.dispatchMouseEvent", {
    type: "mousePressed",
    x: first.x,
    y: first.y,
    button: "left",
    clickCount: 1,
    modifiers,
  });
  for (let i = 1; i < points.length; i++) {
    const pt = points[i];
    if (!pt) continue;
    await cdp.send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: pt.x,
      y: pt.y,
      buttons: 1,
      modifiers,
    });
    await delay(20);
  }
  await cdp.send("Input.dispatchMouseEvent", {
    type: "mouseReleased",
    x: last.x,
    y: last.y,
    button: "left",
    clickCount: 1,
    modifiers,
  });
  await delay(100);
}

export async function pressKey(cdp: CdpSession, key: string, code: string, modifiers = 0): Promise<void> {
  const text = key.length === 1 && (modifiers & (CDP_MOD.CTRL | CDP_MOD.META | CDP_MOD.ALT)) === 0 ? key : undefined;
  await cdp.send("Input.dispatchKeyEvent", {
    type: "keyDown",
    key,
    code,
    modifiers,
    ...(text ? { text } : {}),
  });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key, code, modifiers });
  await delay(60);
}

export async function insertText(cdp: CdpSession, text: string): Promise<void> {
  await cdp.send("Input.insertText", { text });
  await delay(60);
}

export async function dispatchTouch(
  cdp: CdpSession,
  type: "touchStart" | "touchMove" | "touchEnd" | "touchCancel",
  touchPoints: readonly TouchPoint[],
): Promise<void> {
  await cdp.send("Input.dispatchTouchEvent", {
    type,
    touchPoints: touchPoints.map((p, idx) => ({
      x: p.x,
      y: p.y,
      id: p.id ?? idx,
      radiusX: p.radiusX ?? 8,
      radiusY: p.radiusY ?? 8,
      force: p.force ?? (type === "touchEnd" ? 0 : 1),
    })),
  });
  await delay(20);
}

export async function twoFingerPan(cdp: CdpSession, dx: number, dy: number, steps = 6): Promise<void> {
  const ax = 150;
  const ay = 360;
  const bx = 240;
  const by = 360;
  await dispatchTouch(cdp, "touchStart", [
    { id: 1, x: ax, y: ay },
    { id: 2, x: bx, y: by },
  ]);
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    await dispatchTouch(cdp, "touchMove", [
      { id: 1, x: ax + dx * t, y: ay + dy * t },
      { id: 2, x: bx + dx * t, y: by + dy * t },
    ]);
  }
  await dispatchTouch(cdp, "touchEnd", []);
  await delay(100);
}

export async function twoFingerPinch(
  cdp: CdpSession,
  cx: number,
  cy: number,
  halfSpan: { start: number; end: number },
): Promise<void> {
  const steps = 6;
  await dispatchTouch(cdp, "touchStart", [
    { id: 1, x: cx - halfSpan.start, y: cy },
    { id: 2, x: cx + halfSpan.start, y: cy },
  ]);
  for (let i = 1; i <= steps; i++) {
    const h = halfSpan.start + (halfSpan.end - halfSpan.start) * (i / steps);
    await dispatchTouch(cdp, "touchMove", [
      { id: 1, x: cx - h, y: cy },
      { id: 2, x: cx + h, y: cy },
    ]);
  }
  await dispatchTouch(cdp, "touchEnd", []);
  await delay(100);
}

export async function queryBoxes(cdp: CdpSession, selector: string): Promise<RectBox[]> {
  const raw: unknown = await cdp.evalJson(
    `[...document.querySelectorAll(${JSON.stringify(selector)})].map((el) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
    })`,
  );
  return asArray(raw, `boxes(${selector})`).map((item) => {
    const rec = asRecord(item, "RectBox");
    return {
      left: isNumber(rec.left) ? rec.left : 0,
      right: isNumber(rec.right) ? rec.right : 0,
      top: isNumber(rec.top) ? rec.top : 0,
      bottom: isNumber(rec.bottom) ? rec.bottom : 0,
      width: isNumber(rec.width) ? rec.width : 0,
      height: isNumber(rec.height) ? rec.height : 0,
    };
  });
}

export function rectsOverlap(a: RectBox, b: RectBox, tolerance = 1): boolean {
  const x = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  const y = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  return x > tolerance && y > tolerance;
}

export async function queryAriaNodes(cdp: CdpSession): Promise<{ label: string; headingLevel: string | null }[]> {
  const raw: unknown = await cdp.evalJson(
    `[...document.querySelectorAll('.sr-only[role="application"] [data-semantic-node]')].map((el) => ({
      label: el.getAttribute("aria-label") ?? "",
      headingLevel: el.querySelector('[role="heading"]')?.getAttribute("aria-level") ?? null,
    }))`,
  );
  return asArray(raw, "ariaNodes").map((item) => {
    const rec = asRecord(item, "ariaNode");
    return {
      label: isString(rec.label) ? rec.label : "",
      headingLevel: isString(rec.headingLevel) ? rec.headingLevel : null,
    };
  });
}

export async function checkCardRunsNoOverlap(cdp: CdpSession): Promise<{
  cardCount: number;
  runCount: number;
  hasScaleTransform: boolean;
  overlaps: string[];
}> {
  const raw: unknown = await cdp.evalJson(`(() => {
    const cards = [...document.querySelectorAll("[data-card-id]")];
    const hasScaleTransform = cards.some((el) => getComputedStyle(el).transform.includes("scale") || el.style.transform.includes("scale("));
    const runs = [...document.querySelectorAll("[data-card-run]")].map((el) => {
      const r = el.getBoundingClientRect();
      return { text: el.textContent ?? "", left: r.left, right: r.right, top: r.top, bottom: r.bottom };
    });
    const overlaps = [];
    for (let i = 0; i < runs.length; i += 1) {
      for (let j = i + 1; j < runs.length; j += 1) {
        const a = runs[i];
        const b = runs[j];
        const yOverlap = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        const minH = Math.min(a.bottom - a.top, b.bottom - b.top);
        if (minH <= 0 || yOverlap < minH * 0.45) continue;
        const xOverlap = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        if (xOverlap > 1.5) overlaps.push(a.text + " <-> " + b.text);
      }
    }
    return { cardCount: cards.length, runCount: runs.length, hasScaleTransform, overlaps };
  })()`);
  const rec = asRecord(raw, "CardRunReport");
  return {
    cardCount: isNumber(rec.cardCount) ? rec.cardCount : 0,
    runCount: isNumber(rec.runCount) ? rec.runCount : 0,
    hasScaleTransform: rec.hasScaleTransform === true,
    overlaps: asArray(rec.overlaps, "overlaps").filter(isString),
  };
}
