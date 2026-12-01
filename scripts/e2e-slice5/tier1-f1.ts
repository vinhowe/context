import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { waitForSelector } from "../e2e/cdp.ts";
import {
  assertZeroRestingDom,
  checkCardRunsLayout,
  type InspectCard,
  inspectViewport,
  waitForFontsLoaded,
  waitForInspect,
} from "../e2e/inspect.ts";
import { assertEqual, assertOk, type CdpSession } from "../e2e/types.ts";
import {
  captureAndDecode,
  clickFontChoice,
  createCardOnCanvas,
  editCardTextViaDblClick,
  findCard,
  openSlice5Board,
  selectRectCenter,
} from "./canvas-ops.ts";
import { assertRegionHasInk, type DecodedPng } from "./png-assert.ts";
import { type Slice5TestCase } from "./types.ts";

function assertNonNotdefPixelDiff(png: DecodedPng, emojiCard: InspectCard, tofuCard: InspectCard): void {
  const emojiStats = assertRegionHasInk(png, emojiCard, "F1 Emoji card pixels");
  const tofuStats = assertRegionHasInk(png, tofuCard, "F1 Tofu probe card pixels");
  assertOk(
    Math.abs(emojiStats.nonBgCount - tofuStats.nonBgCount) > 10 ||
      Math.abs(emojiStats.meanLuma - tofuStats.meanLuma) > 0.5,
    `Emoji rendered identically to .notdef tofu (${emojiStats.nonBgCount} vs ${tofuStats.nonBgCount} px)`,
  );
}

async function runUnicodeLazyFallbackCheck(cdp: CdpSession, shotsDir: string, saved: string[]): Promise<void> {
  const bootIns = await waitForFontsLoaded(cdp, 34);
  assertEqual(bootIns.fontGeneration, 34, "Expected Web boot to load strictly 34 core fonts");

  const cjk = await createCardOnCanvas(cdp, {
    x: 240,
    y: 180,
    text: "你好世界\n日本語テスト wrapping long prose sentence across multiple lines for AutoHeight verification",
  });
  const arabic = await createCardOnCanvas(cdp, { x: 640, y: 180, text: "مرحبا" });
  const emoji = await createCardOnCanvas(cdp, { x: 240, y: 420, text: "🚀🔥" });
  const tofu = await createCardOnCanvas(cdp, { x: 640, y: 420, text: "\uFFFF\uFFFF" });

  const settled = await waitForFontsLoaded(cdp, 37);
  await delay(250);
  const cjkAfter = findCard(settled.cards, cjk.id);
  const arabicAfter = findCard(settled.cards, arabic.id);
  const emojiAfter = findCard(settled.cards, emoji.id);
  const tofuAfter = findCard(settled.cards, tofu.id);

  checkCardRunsLayout(cjkAfter);
  checkCardRunsLayout(arabicAfter);
  checkCardRunsLayout(emojiAfter);
  assertOk(cjkAfter.runs.length >= 2 || cjkAfter.height >= 70, "Expected multi-line AutoHeight expansion");

  const shot = join(shotsDir, "f1-nonlatin-emoji.png");
  const { png } = await captureAndDecode(cdp, shot);
  saved.push(shot);
  assertRegionHasInk(png, cjkAfter, "F1 CJK card pixels");
  assertRegionHasInk(png, arabicAfter, "F1 Arabic card pixels");
  assertNonNotdefPixelDiff(png, emojiAfter, tofuAfter);
  await assertZeroRestingDom(cdp);
}

export const TIER1_F1: Slice5TestCase[] = [
  {
    id: "S5-F1-T1-1",
    tier: 1,
    features: ["F1"],
    title: "Card prose and heading layout via parley with zero resting DOM",
    smoke: true,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f1-t1-1-${Date.now()}`);
      try {
        const card = await createCardOnCanvas(cdp, { text: "# Heading\n\nBody paragraph text here" });
        checkCardRunsLayout(card);
        assertOk(
          card.runs.some((r) => r.kind.includes("heading")),
          "Missing heading run",
        );
        assertOk(
          card.runs.some((r) => r.text.includes("Body")),
          "Missing body run",
        );
        await assertZeroRestingDom(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F1-T1-2",
    tier: 1,
    features: ["F1"],
    title: "Loose text tool creates borderless AutoWidth text expanding horizontally",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f1-t1-2-${Date.now()}`);
      try {
        const short = await createCardOnCanvas(cdp, { tool: "text", text: "Hi", x: 300, y: 240 });
        assertEqual(short.chrome, "loose", "Expected loose chrome");
        const wide = await editCardTextViaDblClick(cdp, short, " there wider loose line");
        assertOk(wide.width > short.width + 40, `Expected AutoWidth growth: ${short.width} -> ${wide.width}`);
        await assertZeroRestingDom(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F1-T1-3",
    tier: 1,
    features: ["F1"],
    title: "All 5 font voices switch cleanly with normalized pitch and non-blank GPU pixels",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f1-t1-3-${Date.now()}`);
      try {
        const card = await createCardOnCanvas(cdp, { text: "Typography Sample Ox" });
        const runHeights: number[] = [];
        for (const voice of ["sans", "serif", "mono", "sketch", "rounded"] as const) {
          await selectRectCenter(cdp, card);
          await clickFontChoice(cdp, voice);
          const ins = await waitForInspect(
            cdp,
            (i) => i.cards.some((c) => c.id === card.id && c.font === voice),
            `font -> ${voice}`,
          );
          const cur = findCard(ins.cards, card.id);
          checkCardRunsLayout(cur);
          const r0 = cur.runs[0];
          assertOk(r0 !== undefined && r0.bottom > r0.top, `Missing run height for ${voice}`);
          if (r0) runHeights.push(r0.bottom - r0.top);
        }
        const ratio = Math.max(...runHeights) / Math.min(...runHeights);
        assertOk(ratio <= 1.25, `5-voice normalized run height ratio too wide: ${ratio.toFixed(2)}`);
        const shot = join(ctx.screenshotsDir, "f1-5voices.png");
        const { png } = await captureAndDecode(cdp, shot);
        ctx.savedScreenshots.push(shot);
        assertRegionHasInk(png, card, "F1 5-voice card pixels");
        await assertZeroRestingDom(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F1-T1-4",
    tier: 1,
    features: ["F1"],
    title: "Text alignment and font size controls shift parley run geometry deterministically",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f1-t1-4-${Date.now()}`);
      try {
        const card = await createCardOnCanvas(cdp, { text: "AlignMe" });
        await selectRectCenter(cdp, card);
        await waitForSelector(cdp, '[title="Align right"]');
        await cdp.evalJson(`document.querySelector('[title="Align right"]')?.click()`);
        await delay(150);
        const rightRun = findCard((await inspectViewport(cdp)).cards, card.id).runs[0];
        await cdp.evalJson(`document.querySelector('[title="Align left"]')?.click()`);
        await delay(150);
        const leftRun = findCard((await inspectViewport(cdp)).cards, card.id).runs[0];
        assertOk(Boolean(rightRun && leftRun && rightRun.left > leftRun.left + 20), "Align right did not shift run");
        const baseH = leftRun ? leftRun.bottom - leftRun.top : 0;
        for (let i = 0; i < 3; i++) await cdp.evalJson(`document.querySelector('[title="Larger text"]')?.click()`);
        await delay(150);
        const bigRun = findCard((await inspectViewport(cdp)).cards, card.id).runs[0];
        const bigH = bigRun ? bigRun.bottom - bigRun.top : 0;
        assertOk(bigH > baseH + 1, `Larger text did not grow run: ${baseH} -> ${bigH}`);
        for (let i = 0; i < 4; i++) await cdp.evalJson(`document.querySelector('[title="Smaller text"]')?.click()`);
        await delay(150);
        const smallRun = findCard((await inspectViewport(cdp)).cards, card.id).runs[0];
        const smallH = smallRun ? smallRun.bottom - smallRun.top : 0;
        assertOk(smallH < bigH, `Smaller text did not shrink run: ${bigH} -> ${smallH}`);
        await assertZeroRestingDom(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F1-T1-5",
    tier: 1,
    features: ["F1"],
    title: "Lazy fallback fonts render non-tofu CJK, Arabic, and vector Emoji with AutoHeight",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f1-t1-5-${Date.now()}`);
      try {
        await runUnicodeLazyFallbackCheck(cdp, ctx.screenshotsDir, ctx.savedScreenshots);
      } finally {
        await cdp.close();
      }
    },
  },
];
