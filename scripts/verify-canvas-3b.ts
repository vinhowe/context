import { setTimeout as delay } from "node:timers/promises";

export interface CdpLike {
  send: (method: string, params?: Record<string, unknown>) => Promise<Record<string, unknown>>;
  evalJson: <T>(expression: string) => Promise<T>;
  errors?: string[];
}

/** Wait for the canvas element and WASM/sync boot to settle before dispatching events. */
export async function waitForCanvasBoot(cdp: CdpLike, timeoutMs = 15000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ready = await cdp.evalJson<boolean>(
      `Boolean(document.querySelector("canvas")) && document.querySelector("[data-sync-status]")?.getAttribute("data-sync-status") === "online"`,
    );
    if (ready) return;
    await delay(150);
  }
  const snippet = await cdp.evalJson<string>(`(document.body?.innerText ?? "").slice(0, 200)`);
  throw new Error(
    `Timed out waiting for WASM boot (body=${JSON.stringify(snippet)}); browser errors: ${(cdp.errors ?? []).join("; ")}`,
  );
}

export interface Slice3BReport {
  sectionTitle: string;
  connectorBoundStart: boolean;
  connectorBoundEnd: boolean;
  lassoSelectedCount: number;
  grouped: boolean;
}

async function waitFor(cdp: CdpLike, selector: string, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await cdp.evalJson<boolean>(`Boolean(document.querySelector(${JSON.stringify(selector)}))`)) return;
    await delay(100);
  }
  throw new Error(`Timed out waiting for selector: ${selector}`);
}

async function mouseDrag(cdp: CdpLike, points: { x: number; y: number }[]): Promise<void> {
  const first = points[0];
  const last = points[points.length - 1];
  if (!first || !last) return;
  await cdp.send("Input.dispatchMouseEvent", {
    type: "mousePressed",
    x: first.x,
    y: first.y,
    button: "left",
    clickCount: 1,
  });
  for (let i = 1; i < points.length; i += 1) {
    const pt = points[i];
    if (!pt) continue;
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: pt.x, y: pt.y, buttons: 1 });
    await delay(25);
  }
  await cdp.send("Input.dispatchMouseEvent", {
    type: "mouseReleased",
    x: last.x,
    y: last.y,
    button: "left",
    clickCount: 1,
  });
  await delay(150);
}

async function verifySection(cdp: CdpLike): Promise<string> {
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "S", code: "KeyS", modifiers: 8 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "S", code: "KeyS", modifiers: 8 });
  await delay(80);
  await mouseDrag(cdp, [
    { x: 540, y: 120 },
    { x: 740, y: 280 },
    { x: 940, y: 460 },
  ]);
  await waitFor(cdp, "[data-section-id]");
  await waitFor(cdp, "[data-section-inspector]");

  const hdr = await cdp.evalJson<{ x: number; y: number }>(
    `(() => { const r = document.querySelector("[data-section-id]").getBoundingClientRect(); return { x: r.left + 20, y: r.top + r.height * 0.5 }; })()`,
  );
  await cdp.evalJson(
    `document.querySelector("canvas").dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: ${hdr.x}, clientY: ${hdr.y} }))`,
  );
  await waitFor(cdp, "[data-section-title-input]");
  await cdp.send("Input.insertText", { text: "Architecture" });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter" });
  await delay(150);

  const title = await cdp.evalJson<string>(
    `document.querySelector("[data-section-id]")?.getAttribute("data-section-title") ?? ""`,
  );
  if (title !== "Architecture") throw new Error(`Expected renamed section "Architecture", got "${title}"`);
  return title;
}

async function verifyConnector(cdp: CdpLike): Promise<{ start: boolean; end: boolean }> {
  const boxes = await cdp.evalJson<{ left: number; right: number; top: number; bottom: number }[]>(
    `[...document.querySelectorAll("[data-card-id]")].map((el) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; })`,
  );
  const a = boxes[0];
  const b = boxes[1];
  if (!a || !b) throw new Error(`Need at least 2 cards for connector verification, found ${boxes.length}`);

  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "a", code: "KeyA", text: "a" });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "a", code: "KeyA" });
  await delay(80);

  const startPt = { x: a.left, y: (a.top + a.bottom) * 0.5 };
  const endPt = { x: b.right, y: (b.top + b.bottom) * 0.5 };
  await mouseDrag(cdp, [startPt, { x: (startPt.x + endPt.x) * 0.5, y: (startPt.y + endPt.y) * 0.5 }, endPt]);
  await waitFor(cdp, '[data-connector-handle="start"]');
  await waitFor(cdp, "[data-connector-inspector]");

  const start = await cdp.evalJson<boolean>(
    `document.querySelector('[data-connector-handle="start"]')?.getAttribute("data-bound") === "true"`,
  );
  const end = await cdp.evalJson<boolean>(
    `document.querySelector('[data-connector-handle="end"]')?.getAttribute("data-bound") === "true"`,
  );
  if (!start || !end) throw new Error(`Expected both connector ends bound, got start=${start} end=${end}`);
  return { start, end };
}

async function verifyLassoAndGroup(cdp: CdpLike): Promise<{ count: number; grouped: boolean }> {
  const union = await cdp.evalJson<{ minX: number; minY: number; maxX: number; maxY: number }>(
    `(() => {
      const rs = [...document.querySelectorAll("[data-card-id]")].map((el) => el.getBoundingClientRect());
      return {
        minX: Math.min(...rs.map((r) => r.left)) - 18,
        minY: Math.min(...rs.map((r) => r.top)) - 18,
        maxX: Math.max(...rs.map((r) => r.right)) + 18,
        maxY: Math.max(...rs.map((r) => r.bottom)) + 18,
      };
    })()`,
  );
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "l", code: "KeyL", text: "l" });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "l", code: "KeyL" });
  await delay(80);
  await mouseDrag(cdp, [
    { x: union.minX, y: union.minY },
    { x: union.maxX, y: union.minY },
    { x: union.maxX, y: union.maxY },
    { x: union.minX, y: union.maxY },
    { x: union.minX, y: union.minY },
  ]);
  await waitFor(cdp, "[data-selection-box]");
  const count = await cdp.evalJson<number>(
    `Number(document.querySelector("[data-selection-box]")?.getAttribute("data-selected-count") ?? "0")`,
  );
  if (count < 2) throw new Error(`Expected lasso to select >= 2 nodes, got ${count}`);

  await waitFor(cdp, '[data-selection-action="group"]');
  await cdp.evalJson(`document.querySelector('[data-selection-action="group"]')?.click()`);
  await waitFor(cdp, '[data-selection-action="ungroup"]');
  await delay(120);
  await cdp.evalJson(`document.querySelector('[data-selection-action="ungroup"]')?.click()`);
  await waitFor(cdp, '[data-selection-action="group"]');
  await delay(120);
  return { count, grouped: true };
}

/** Exercise Slice 3B: FigJam Section + inline rename, bound Elbow Connector, Freehand Lasso, and Group. */
export async function verifySlice3B(cdp: CdpLike): Promise<Slice3BReport> {
  const sectionTitle = await verifySection(cdp);
  const conn = await verifyConnector(cdp);
  const lasso = await verifyLassoAndGroup(cdp);
  return {
    sectionTitle,
    connectorBoundStart: conn.start,
    connectorBoundEnd: conn.end,
    lassoSelectedCount: lasso.count,
    grouped: lasso.grouped,
  };
}
