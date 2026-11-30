import { join } from "node:path";
import { queryBoxes } from "../e2e-cdp-input.ts";
import { createBoardApi, createShareLinkApi } from "../e2e-clients.ts";
import { makeGuestHeaders } from "../e2e-sync-client.ts";
import { assertEqual, assertOk } from "../e2e-types.ts";
import { captureAndDecode, seedNodeMcp, seedStyledCardMcp } from "./canvas-ops.ts";
import { openSlice5GuestPage } from "./guest-blob-proxy.ts";
import { assertZeroRestingDom, waitForInspect } from "./inspect.ts";
import { fetchBlobApi, makeMediaNode, makeSolidPng, uploadBlobOk } from "./media-fixtures.ts";
import { assertRegionHasInk } from "./png-assert.ts";
import { type Slice5TestCase } from "./types.ts";

export const TIER4_SCENARIOS_C: Slice5TestCase[] = [
  {
    id: "S5-S4",
    tier: 4,
    features: ["F2", "F7", "F8", "F10", "F11", "F13"],
    title: "Shared Guest Board Security & Rendering Audit across Board A & Board B",
    smoke: false,
    run: async (ctx) => {
      const bA = `s5-s4-a-${Date.now()}`;
      const bB = `s5-s4-b-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: bA, title: bA });
      await createBoardApi(ctx.ownerUrl, { id: bB, title: bB });
      const upA = await uploadBlobOk(ctx.ownerUrl, makeSolidPng(24, 24, [50, 200, 90, 255]), "image/png");
      const upB = await uploadBlobOk(ctx.ownerUrl, makeSolidPng(24, 24, [200, 50, 90, 255]), "image/png");
      await seedStyledCardMcp(ctx.ownerUrl, bA, { id: "s4-c", x: 100, y: 120, text: "Guest Math $$\\pi r^2$$" });
      await seedNodeMcp(
        ctx.ownerUrl,
        bA,
        makeMediaNode("s4-m", { x: 400, y: 120, sha256: upA.sha256, kind: "image", isLocked: true }),
      );
      await seedNodeMcp(
        ctx.ownerUrl,
        bB,
        makeMediaNode("s4-mb", { x: 100, y: 120, sha256: upB.sha256, kind: "image" }),
      );
      const shareA = await createShareLinkApi(ctx.ownerUrl, { board_id: bA, role: "view" });
      const cross = await fetchBlobApi(ctx.guestUrl, upB.sha256, {
        boardId: bA,
        headers: makeGuestHeaders({
          originSecret: ctx.originSecret,
          boardId: bA,
          role: "view",
          jti: shareA.jti,
          exp: shareA.exp,
        }),
      });
      assertOk(cross.status === 403 || cross.status === 404, "Cross-board guest blob leaked");
      const guest = await openSlice5GuestPage(ctx, bA, { guestRole: "view" });
      try {
        const ins = await waitForInspect(
          guest.cdp,
          (i) => i.media.some((m) => m.status === "loaded") && i.cards.length === 1,
          "guest board A",
        );
        assertOk((ins.cards[0]?.runs.length ?? 0) > 0, "Guest math card missing runs");
        const shot = join(ctx.screenshotsDir, "s5-s4-guest.png");
        const { png } = await captureAndDecode(guest.cdp, shot);
        ctx.savedScreenshots.push(shot);
        assertRegionHasInk(png, ins.cards[0] ?? { left: 100, top: 120, width: 200, height: 80 }, "Guest math pixels");
        assertEqual(
          (await queryBoxes(guest.cdp, "[data-board-switcher-trigger]")).length,
          0,
          "Guest saw board switcher",
        );
        await assertZeroRestingDom(guest.cdp);
      } finally {
        await guest.cdp.close();
      }
    },
  },
];
