import assert from "node:assert/strict";
import test from "node:test";
import {
  analyzeCardRuns,
  assertZeroRestingWidgetDom,
  assertZeroRetiredDom,
  type CanvasViewportInspection,
  cardText,
  centerOf,
  checkCardRunsLayout,
  connectorLabelBox,
  type InspectCard,
  type InspectCdp,
  type InspectConnector,
  type InspectSection,
  type InspectSelection,
  inspectViewport,
  parseViewportInspection,
  queryInspectCards,
  queryInspectConnectors,
  queryInspectSections,
  queryInspectWidgets,
  queryLabeledConnectors,
  sectionHeaderBox,
  selectionCount,
  waitForInspect,
  waitForInspectCards,
  waitForInspectConnectorHandle,
  waitForInspectConnectorLabel,
  waitForInspectSection,
  waitForInspectSelectionBox,
  waitForInspectWidget,
  widgetBox,
} from "./inspect.ts";

function samplePayload(): CanvasViewportInspection {
  return {
    viewport: { width: 1280, height: 820, dpr: 2 },
    camera: { x: 0, y: 0, zoom: 1 },
    fontGeneration: 3,
    cards: [
      {
        id: "c1",
        left: 100,
        top: 120,
        right: 320,
        bottom: 240,
        width: 220,
        height: 120,
        rotationRad: 0,
        chrome: "card",
        font: "sans",
        isEditing: false,
        isLocked: false,
        runs: [
          { left: 112, top: 132, right: 180, bottom: 152, kind: "heading", text: "Hello" },
          { left: 184, top: 132, right: 240, bottom: 152, kind: "prose", text: "World" },
        ],
      },
    ],
    sections: [
      {
        id: "s1",
        left: 80,
        top: 100,
        width: 400,
        height: 300,
        title: "Architecture",
        pillLeft: 80,
        pillTop: 66,
        pillWidth: 120,
        pillHeight: 28,
        isEditing: false,
      },
    ],
    connectors: [
      {
        id: "k1",
        startX: 320,
        startY: 180,
        endX: 500,
        endY: 180,
        label: "RPC",
        labelLeft: 390,
        labelTop: 168,
        labelWidth: 40,
        labelHeight: 24,
        isEditing: false,
      },
      { id: "k2", startX: 10, startY: 10, endX: 50, endY: 50, label: "", isEditing: false },
    ],
    selection: {
      box: { left: 100, top: 120, width: 220, height: 120, rotationRad: 0.25 },
      handles: [{ kind: "se", x: 320, y: 240 }],
      rotateHandle: { x: 210, y: 96 },
      hoverBox: { left: 100, top: 120, width: 220, height: 120 },
      marquee: { left: 0, top: 0, width: 50, height: 50 },
      lassoPoints: [{ x: 10, y: 20 }],
      snapGuides: [{ axis: "x", pos: 100 }],
      connectorHandles: [{ kind: "start", x: 320, y: 180, bound: true }],
      connectorSnapPoint: { x: 320, y: 180 },
      selectedCount: 1,
      selectedIds: ["c1"],
    },
    media: [
      {
        id: "m1",
        left: 10,
        top: 20,
        width: 100,
        height: 80,
        kind: "pdf_page",
        sha256: "abc",
        pageIndex: 2,
        isLocked: true,
        status: "ready",
      },
    ],
    widgets: [
      { id: "w1", left: 400, top: 400, width: 200, height: 150, active: false, hasSnapshot: true, status: "ok" },
    ],
    peers: [{ peerId: "p1", name: "Alice", x: 200, y: 210 }],
  };
}

void test("parseViewportInspection accepts full valid payload, minimal optional payload, and null optionals", () => {
  const full = samplePayload();
  const parsed = parseViewportInspection(JSON.parse(JSON.stringify(full)) as unknown);
  assert.deepEqual(parsed, full);

  const minimalRaw: unknown = {
    viewport: { width: 800, height: 600, dpr: 1 },
    camera: { x: 10, y: 20, zoom: 1.5 },
    fontGeneration: 1,
    cards: [],
    sections: [],
    connectors: [{ id: "k0", startX: 0, startY: 0, endX: 10, endY: 10, label: "", isEditing: false }],
    selection: {
      box: null,
      hoverBox: null,
      marquee: null,
      rotateHandle: null,
      connectorSnapPoint: null,
      handles: [],
      lassoPoints: [],
      snapGuides: [],
      connectorHandles: [{ kind: "end", x: 10, y: 10 }],
    },
    media: [],
    widgets: [],
    peers: [],
  };
  const minimal = parseViewportInspection(minimalRaw);
  assert.equal(minimal.selection.box, undefined);
  assert.equal(minimal.selection.hoverBox, undefined);
  assert.equal(minimal.selection.selectedCount, undefined);
  assert.equal(minimal.selection.connectorHandles[0]?.bound, undefined);
});

void test("parseViewportInspection rejects malformed payloads strictly", () => {
  assert.throws(() => parseViewportInspection(null), /Expected object/);
  assert.throws(() => parseViewportInspection({}), /Expected object for viewport/);

  const badDpr = samplePayload();
  badDpr.viewport.dpr = Number.NaN;
  assert.throws(() => parseViewportInspection(badDpr), /finite number/);

  const badCard = JSON.parse(JSON.stringify(samplePayload())) as Record<string, unknown>;
  badCard.cards = [{ id: 123 }];
  assert.throws(() => parseViewportInspection(badCard), /Expected string for card.id/);

  const badBound = JSON.parse(JSON.stringify(samplePayload())) as {
    selection: { connectorHandles: { kind: string; x: number; y: number; bound: unknown }[] };
  };
  const firstHandle = badBound.selection.connectorHandles[0];
  if (firstHandle) firstHandle.bound = "true";
  assert.throws(() => parseViewportInspection(badBound), /Expected boolean for connectorHandle.bound/);

  const badSelIds = JSON.parse(JSON.stringify(samplePayload())) as { selection: { selectedIds: unknown } };
  badSelIds.selection.selectedIds = [42];
  assert.throws(() => parseViewportInspection(badSelIds), /Expected string for selection.selectedId/);
});

void test("analyzeCardRuns and checkCardRunsLayout detect overlaps accurately without false positives", () => {
  const baseCard: InspectCard = {
    id: "c1",
    left: 0,
    top: 0,
    right: 300,
    bottom: 200,
    width: 300,
    height: 200,
    rotationRad: 0,
    chrome: "card",
    font: "sans",
    isEditing: false,
    isLocked: false,
    runs: [
      { left: 10, top: 10, right: 100, bottom: 30, kind: "prose", text: "Line1A" },
      { left: 101, top: 10, right: 180, bottom: 30, kind: "prose", text: "Line1B" },
      { left: 10, top: 34, right: 120, bottom: 54, kind: "prose", text: "Line2" },
      { left: 10, top: 60, right: 80, bottom: 60, kind: "prose", text: "ZeroHeight" },
    ],
  };
  const clean = analyzeCardRuns([baseCard]);
  assert.equal(clean.cardCount, 1);
  assert.equal(clean.runCount, 4);
  assert.deepEqual(clean.overlaps, []);
  checkCardRunsLayout(baseCard);

  const overlapping: InspectCard = {
    ...baseCard,
    runs: [
      { left: 10, top: 10, right: 100, bottom: 30, kind: "prose", text: "Alpha" },
      { left: 95, top: 12, right: 160, bottom: 32, kind: "prose", text: "Beta" },
    ],
  };
  const bad = analyzeCardRuns([overlapping]);
  assert.equal(bad.overlaps.length, 1);
  assert.ok(bad.overlaps[0]?.includes("c1[0,1]: Alpha <-> Beta (5.0px)"));
  assert.throws(() => checkCardRunsLayout(overlapping), /Overlapping runs in c1/);

  const duplicateCard: InspectCard = { ...baseCard, id: "c2" };
  const stackedClean = analyzeCardRuns([baseCard, duplicateCard]);
  assert.equal(stackedClean.cardCount, 2);
  assert.equal(stackedClean.runCount, 8);
  assert.deepEqual(stackedClean.overlaps, []);

  const stackedWithBad = analyzeCardRuns([baseCard, { ...overlapping, id: "c2" }]);
  assert.equal(stackedWithBad.cardCount, 2);
  assert.equal(stackedWithBad.runCount, 6);
  assert.equal(stackedWithBad.overlaps.length, 1);
  assert.ok(stackedWithBad.overlaps[0]?.includes("c2[0,1]: Alpha <-> Beta (5.0px)"));
});

void test("cardText, centerOf, selectionCount, sectionHeaderBox, and connectorLabelBox behave as specified", () => {
  const payload = samplePayload();
  const card = payload.cards[0];
  assert.ok(card);
  assert.equal(cardText(card), "Hello World");
  assert.equal(cardText({ ...card, runs: [] }), "");
  assert.deepEqual(centerOf(card), { x: 210, y: 180 });

  const selWithCount: InspectSelection = {
    box: { left: 0, top: 0, width: 10, height: 10, rotationRad: 0 },
    handles: [],
    lassoPoints: [],
    snapGuides: [],
    connectorHandles: [],
    selectedCount: 3,
    selectedIds: ["a", "b"],
  };
  assert.equal(selectionCount(selWithCount), 3);

  const selWithIds: InspectSelection = { ...selWithCount, selectedCount: undefined };
  assert.equal(selectionCount(selWithIds), 2);

  const selWithBoxFallback: InspectSelection = { ...selWithIds, selectedIds: undefined };
  assert.equal(selectionCount(selWithBoxFallback), 1);

  const selEmpty: InspectSelection = { ...selWithBoxFallback, box: undefined };
  assert.equal(selectionCount(selEmpty), 0);

  const sec: InspectSection | undefined = payload.sections[0];
  assert.ok(sec);
  assert.deepEqual(sectionHeaderBox(sec), { left: 80, top: 66, right: 200, bottom: 94, width: 120, height: 28 });

  const labeled: InspectConnector | undefined = payload.connectors[0];
  const unlabeled: InspectConnector | undefined = payload.connectors[1];
  assert.ok(labeled && unlabeled);
  assert.deepEqual(connectorLabelBox(labeled), { left: 390, top: 168, right: 430, bottom: 192, width: 40, height: 24 });
  assert.equal(connectorLabelBox(unlabeled), null);
});

void test("InspectCdp query and wait helpers work against mock CDP", async () => {
  const payload = samplePayload();
  let calls = 0;
  const mockCdp: InspectCdp = {
    evalJson: <T>(expr: string): Promise<T> => {
      calls += 1;
      if (expr.includes("querySelectorAll")) return Promise.resolve(0 as T);
      return Promise.resolve(payload as T);
    },
  };

  assert.equal((await inspectViewport(mockCdp)).fontGeneration, 3);
  assert.equal((await waitForInspect(mockCdp, (ins) => ins.fontGeneration >= 3, "fonts")).fontGeneration, 3);
  assert.equal((await queryInspectCards(mockCdp)).length, 1);
  assert.equal((await queryInspectSections(mockCdp)).length, 1);
  assert.equal((await queryInspectConnectors(mockCdp)).length, 2);
  assert.equal((await queryLabeledConnectors(mockCdp)).length, 1);
  assert.equal((await waitForInspectCards(mockCdp, 1)).length, 1);
  assert.equal((await waitForInspectSection(mockCdp, "Architecture")).id, "s1");
  assert.equal((await waitForInspectConnectorHandle(mockCdp, "start")).bound, true);
  assert.equal((await waitForInspectConnectorLabel(mockCdp, "RPC")).id, "k1");
  assert.equal((await waitForInspectSelectionBox(mockCdp)).box?.rotationRad, 0.25);
  await assertZeroRetiredDom(mockCdp);
  assert.ok(calls >= 12);

  const nullCdp: InspectCdp = { evalJson: <T>(): Promise<T> => Promise.resolve(null as T) };
  await assert.rejects(() => inspectViewport(nullCdp), /returned null\/undefined/);

  const nonZeroDomCdp: InspectCdp = { evalJson: <T>(): Promise<T> => Promise.resolve(2 as T) };
  await assert.rejects(() => assertZeroRetiredDom(nonZeroDomCdp), /Expected 0 retired resting DOM nodes, found 2/);
});

void test("assertZeroRetiredDom includes creating-* selectors and all 23 retired attributes", async () => {
  let capturedExpr = "";
  const captureCdp: InspectCdp = {
    evalJson: <T>(expr: string): Promise<T> => {
      capturedExpr = expr;
      return Promise.resolve(0 as T);
    },
  };
  await assertZeroRetiredDom(captureCdp);
  const match = /document\.querySelectorAll\((.+)\)\.length$/.exec(capturedExpr);
  assert.ok(match?.[1], "Expected querySelectorAll expression");
  const selectorList = String(JSON.parse(match[1]))
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  assert.equal(selectorList.length, 23);
  assert.ok(selectorList.includes("[data-creating-text-box]"), "Missing [data-creating-text-box]");
  assert.ok(selectorList.includes("[data-creating-card-box]"), "Missing [data-creating-card-box]");
  assert.ok(selectorList.includes("[data-creating-section-box]"), "Missing [data-creating-section-box]");
  const chromeAttr = ["card", "chrome"].join("-");
  assert.ok(selectorList.includes(`:not([data-card-editor])[data-${chromeAttr}]`));
});

void test("waitForInspect helpers retry across transient null and bridge errors", async () => {
  const payload = samplePayload();
  let nullPolls = 0;
  const transientNullCdp: InspectCdp = {
    evalJson: <T>(): Promise<T> => {
      nullPolls += 1;
      return Promise.resolve((nullPolls === 1 ? null : payload) as T);
    },
  };
  const cards = await waitForInspectCards(transientNullCdp, 1, 1000);
  assert.equal(cards.length, 1);
  assert.equal(nullPolls, 2);

  let errPolls = 0;
  const transientErrCdp: InspectCdp = {
    evalJson: <T>(): Promise<T> => {
      errPolls += 1;
      if (errPolls === 1) return Promise.reject(new Error("Canvas bridge not ready"));
      return Promise.resolve(payload as T);
    },
  };
  const sec = await waitForInspectSection(transientErrCdp, "Architecture", 1000);
  assert.equal(sec.id, "s1");
  assert.equal(errPolls, 2);

  const alwaysNullCdp: InspectCdp = { evalJson: <T>(): Promise<T> => Promise.resolve(null as T) };
  await assert.rejects(() => waitForInspectCards(alwaysNullCdp, 1, 50), /Timed out waiting for inspect: cards >= 1/);

  const alwaysErrCdp: InspectCdp = {
    evalJson: <T>(): Promise<T> => Promise.reject(new Error("Canvas bridge not ready")),
  };
  await assert.rejects(
    () => waitForInspectSelectionBox(alwaysErrCdp, 50),
    /Timed out waiting for inspect: selection\.box: Canvas bridge not ready/,
  );
});

void test("widget inspect helpers query, match, box, and enforce zero resting widget DOM", async () => {
  const resting = samplePayload();
  const errored = samplePayload();
  if (errored.widgets[0]) errored.widgets[0] = { ...errored.widgets[0], status: "error" };

  let polls = 0;
  let capturedSelector = "";
  const cdp: InspectCdp = {
    evalJson: <T>(expr: string): Promise<T> => {
      if (expr.includes("querySelectorAll")) {
        capturedSelector = expr;
        return Promise.resolve(0 as T);
      }
      polls += 1;
      return Promise.resolve((polls === 1 ? resting : errored) as T);
    },
  };

  const list = await queryInspectWidgets(cdp);
  assert.equal(list.length, 1);
  const w0 = list[0];
  assert.ok(w0);
  assert.equal(w0.id, "w1");
  assert.deepEqual(widgetBox(w0), { left: 400, top: 400, right: 600, bottom: 550, width: 200, height: 150 });

  const matched = await waitForInspectWidget(cdp, "w1", {
    match: (w) => !w.active && w.status === "error",
    timeoutMs: 1000,
    label: "w1 error",
  });
  assert.equal(matched.status, "error");

  await assertZeroRestingWidgetDom(cdp);
  for (const attr of [
    "[data-widget-id]",
    "[data-widget-snapshot]",
    "[data-widget-preview]",
    "[data-widget-fallback]",
  ]) {
    assert.ok(capturedSelector.includes(attr), `Missing ${attr} in assertZeroRestingWidgetDom`);
  }

  const badWidgetDomCdp: InspectCdp = { evalJson: <T>(): Promise<T> => Promise.resolve(1 as T) };
  await assert.rejects(
    () => assertZeroRestingWidgetDom(badWidgetDomCdp),
    /Expected 0 resting widget DOM nodes, found 1/,
  );

  await assert.rejects(
    () =>
      waitForInspectWidget({ evalJson: <T>(): Promise<T> => Promise.resolve(resting as T) }, "missing", {
        timeoutMs: 50,
      }),
    /Timed out waiting for inspect: widget "missing"/,
  );
});
