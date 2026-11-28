import { setTimeout as delay } from "node:timers/promises";
import { waitForCondition, waitForSelector } from "./e2e-cdp.ts";
import { dblClickCanvas, insertText, pressKey } from "./e2e-cdp-input.ts";
import { httpJson, mcpToolCall } from "./e2e-clients.ts";
import {
  assertNoBrowserErrors,
  createCardViaToolbar,
  makeCardNode,
  openBoardPage,
  openPalette,
} from "./e2e-page-ops.ts";
import { asRecord, assertEqual, assertOk, asString, type TestCase } from "./e2e-types.ts";

export const TIER2_CMD_PALETTE: TestCase[] = [
  {
    id: "F6-T2-1",
    tier: 2,
    features: ["F6"],
    title: "Command Palette query with zero hits renders clean empty state",
    smoke: true,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `f6-empty-${Date.now()}`);
      try {
        await openPalette(cdp, "zzznonexistentquery999");
        const count = await cdp.evalJson<number>(
          `document.querySelectorAll('[role="dialog"][aria-label="Command Palette"] [role="option"]').length`,
        );
        assertEqual(count, 0, "Expected 0 matching palette options");
        await pressKey(cdp, "Escape", "Escape");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F6-T2-2",
    tier: 2,
    features: ["F6"],
    title: "Disabled Command Palette action has aria-disabled=true and does not execute on Enter",
    smoke: true,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `f6-disabled-${Date.now()}`);
      try {
        await openPalette(cdp, "Undo");
        const disabled = await cdp.evalJson<string | null>(
          `document.querySelector('[role="option"][aria-selected="true"]')?.getAttribute("aria-disabled") ?? null`,
        );
        assertEqual(disabled, "true", "Undo with empty history must be aria-disabled=true");
        await pressKey(cdp, "Enter", "Enter");
        await delay(80);
        const stillOpen = await cdp.evalJson<boolean>(
          `Boolean(document.querySelector('[role="dialog"][aria-label="Command Palette"]'))`,
        );
        assertOk(stillOpen, "Pressing Enter on disabled action should not close palette");
        await pressKey(cdp, "Escape", "Escape");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F6-T2-3",
    tier: 2,
    features: ["F6"],
    title: "Read-only guest filters Command Palette actions and omits private FTS5 results",
    smoke: false,
    run: async (ctx) => {
      const privRes = await httpJson(`${ctx.ownerUrl}/api/boards`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "PrivateVaultBoard" }),
      });
      assertOk(privRes.status === 200 || privRes.status === 201, `Create PrivateVaultBoard status=${privRes.status}`);
      const privId = asString(asRecord(privRes.body, "privBoard").id, "privBoard.id");
      await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: privId,
        command: { cmd: "create_node", node: makeCardNode("pv-1", 60, 60), agent_turn: null },
      });
      await mcpToolCall(ctx.ownerUrl, "canvas_edit_card_text", {
        board_id: privId,
        node_id: "pv-1",
        insert_text: "PrivateVaultSecretToken",
      });
      const cdp = await openBoardPage(ctx, "home", { guestQuery: true, guestRole: "view" });
      try {
        await openPalette(cdp, "New Card");
        const enabledNewCard = await cdp.evalJson<number>(
          `[...document.querySelectorAll('[role="dialog"][aria-label="Command Palette"] [role="option"]')].filter((e) => (e.textContent ?? "").includes("New Card") && e.getAttribute("aria-disabled") !== "true").length`,
        );
        assertEqual(enabledNewCard, 0, "Read-only guest must not have enabled New Card action");
        await pressKey(cdp, "a", "KeyA", 2);
        await pressKey(cdp, "Backspace", "Backspace");
        await insertText(cdp, "PrivateVaultSecretToken");
        await delay(180);
        const ftsOptions = await cdp.evalJson<string>(
          `[...document.querySelectorAll('[role="dialog"][aria-label="Command Palette"] [role="option"]')].map((e) => e.textContent ?? "").join(" | ")`,
        );
        assertOk(
          !ftsOptions.includes("PrivateVaultSecretToken") && !ftsOptions.includes("PrivateVaultBoard"),
          `Guest palette leaked private board FTS5 result: ${ftsOptions}`,
        );
        await pressKey(cdp, "Escape", "Escape");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F6-T2-4",
    tier: 2,
    features: ["F6"],
    title: "Ctrl+K opens Command Palette even while editing inside CardEditorOverlay",
    smoke: true,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `f6-while-edit-${Date.now()}`);
      try {
        const card = await createCardViaToolbar(cdp, "EditFocus");
        await dblClickCanvas(cdp, card.left + card.width * 0.5, card.top + card.height * 0.5);
        await waitForSelector(cdp, "[data-card-editor] .cm-content");
        await openPalette(cdp);
        const opened = await cdp.evalJson<boolean>(
          `Boolean(document.querySelector('[role="dialog"][aria-label="Command Palette"]'))`,
        );
        assertOk(opened, "Ctrl+K failed to open Command Palette while editing card");
        await pressKey(cdp, "Escape", "Escape");
        await pressKey(cdp, "Escape", "Escape");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F6-T2-5",
    tier: 2,
    features: ["F6"],
    title: "Rapid typing in Cmd+K avoids out-of-order stale FTS5 search overwrite",
    smoke: false,
    run: async (ctx) => {
      const bRes = await httpJson(`${ctx.ownerUrl}/api/boards`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "StaleSearchBoard" }),
      });
      assertOk(bRes.status === 200 || bRes.status === 201, `Create StaleSearchBoard status=${bRes.status}`);
      const bid = asString(asRecord(bRes.body, "b").id, "b.id");
      await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: bid,
        command: { cmd: "create_node", node: makeCardNode("stale-1", 60, 60), agent_turn: null },
      });
      await mcpToolCall(ctx.ownerUrl, "canvas_edit_card_text", {
        board_id: bid,
        node_id: "stale-1",
        insert_text: "AlphaBeaconToken",
      });
      const cdp = await openBoardPage(ctx, "home");
      try {
        await openPalette(cdp, "AlphaBeaconToken");
        await waitForCondition(
          async () =>
            (
              await cdp.evalJson<string>(
                `document.querySelector('[role="dialog"][aria-label="Command Palette"] [role="listbox"]')?.textContent ?? ""`,
              )
            ).includes("AlphaBeaconToken"),
          "Initial AlphaBeaconToken FTS5 result appeared",
        );
        await insertText(cdp, "zzzzunlikely999");
        await waitForCondition(
          async () =>
            !(
              await cdp.evalJson<string>(
                `document.querySelector('[role="dialog"][aria-label="Command Palette"] [role="listbox"]')?.textContent ?? ""`,
              )
            ).includes("AlphaBeaconToken"),
          "Refined query cleared AlphaBeaconToken result",
        );
        await delay(150);
        const text = await cdp.evalJson<string>(
          `document.querySelector('[role="dialog"][aria-label="Command Palette"] [role="listbox"]')?.textContent ?? ""`,
        );
        assertOk(!text.includes("AlphaBeaconToken"), "Stale search response overwrote newer query");
        await pressKey(cdp, "Escape", "Escape");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
];
