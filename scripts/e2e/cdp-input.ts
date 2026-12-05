import { setTimeout as delay } from "node:timers/promises";
import { analyzeCardRuns, assertZeroRetiredDom, queryInspectCards } from "./inspect.ts";
import type { CdpSession } from "./types.ts";

export async function pressKey(
  cdp: Pick<CdpSession, "send">,
  key: string,
  code: string,
  opts?: { modifiers?: number; text?: string; keyUp?: boolean },
): Promise<void> {
  const base = { key, code, ...(opts?.modifiers !== undefined ? { modifiers: opts.modifiers } : {}) };
  await cdp.send("Input.dispatchKeyEvent", {
    type: "keyDown",
    ...base,
    ...(opts?.text !== undefined ? { text: opts.text } : {}),
  });
  if (opts?.keyUp !== false) await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
}

export async function clickMouse(cdp: Pick<CdpSession, "send">, x: number, y: number, clickCount = 1): Promise<void> {
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount });
}

export async function dragMouse(
  cdp: Pick<CdpSession, "send">,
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

export async function checkCardRunsNoOverlap(cdp: CdpSession): Promise<{
  cardCount: number;
  runCount: number;
  hasScaleTransform: boolean;
  overlaps: string[];
}> {
  await assertZeroRetiredDom(cdp);
  const report = analyzeCardRuns(await queryInspectCards(cdp));
  return { ...report, hasScaleTransform: false };
}
