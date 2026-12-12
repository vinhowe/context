import { writeFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";
import { beforeEach, describe, expect, it } from "vitest";
import { useTempDirs } from "$tests/test-electron-fakes";
import {
  buildGoogleAuthUaPreloadCjs,
  clampExtensionPopupPosition,
  computeExtensionWindowBounds,
  EXTENSION_BROWSER_SYNC_CJS,
  EXTENSION_SW_SHIM_CJS,
  ExtensionLogStore,
  extensionIdFromUrl,
  inspectUnpackedManifest,
  loadExtensionConfig,
  normalizeLogLevel,
  parseExtensionIdInput,
  parseLoadWarning,
  saveExtensionConfig,
} from "./extensions-store.js";

describe("browser extensions-store helpers", () => {
  const makeDir = useTempDirs("ctx-ext-store-");
  let dir = "";

  beforeEach(() => {
    dir = makeDir();
  });

  it("extracts Chrome extension IDs from raw IDs and Web Store URLs", () => {
    const bw = "nngceckbapebfimnlniiiahkandclblb";
    expect(parseExtensionIdInput(bw)).toBe(bw);
    expect(
      parseExtensionIdInput(`https://chromewebstore.google.com/detail/bitwarden-password-manage/${bw}?hl=en`),
    ).toBe(bw);
    expect(parseExtensionIdInput(`https://chrome.google.com/webstore/detail/${bw}`)).toBe(bw);
    expect(parseExtensionIdInput("not-an-id")).toBeNull();
  });

  it("validates unpacked manifest.json files cleanly", () => {
    expect(inspectUnpackedManifest(dir)).toEqual({ ok: false, error: "Selected folder has no manifest.json" });

    writeFileSync(join(dir, "manifest.json"), "{bad json");
    expect(inspectUnpackedManifest(dir).ok).toBe(false);

    writeFileSync(
      join(dir, "manifest.json"),
      JSON.stringify({
        manifest_version: 3,
        name: "Demo Ext",
        version: "1.2.3",
        background: { service_worker: "sw.js" },
        action: { default_popup: "popup.html" },
        options_page: "options.html",
      }),
    );
    expect(inspectUnpackedManifest(dir)).toEqual({ ok: true });
  });

  it("persists and deduplicates unpacked extension paths", () => {
    const extA = join(dir, "ext-a");
    const extB = join(dir, "ext-b");
    saveExtensionConfig(dir, { unpackedPaths: [extA, extB, extA], disabled: [] });
    expect(loadExtensionConfig(dir).unpackedPaths).toEqual([extA, extB]);
  });

  it("parses Electron ExtensionLoadWarning text and maps extension URLs", () => {
    const parsed = parseLoadWarning(
      "Warnings loading extension at /tmp/my-ext:\n  Permission 'sidePanel' is unknown.\n  Permission 'privacy' is unknown.",
    );
    expect(parsed).toEqual({
      path: "/tmp/my-ext",
      warnings: ["Permission 'sidePanel' is unknown.", "Permission 'privacy' is unknown."],
    });
    expect(extensionIdFromUrl("chrome-extension://nngceckbapebfimnlniiiahkandclblb/background.js")).toBe(
      "nngceckbapebfimnlniiiahkandclblb",
    );
    expect(extensionIdFromUrl("https://example.com")).toBeNull();
    expect(normalizeLogLevel(3)).toBe("error");
    expect(normalizeLogLevel("warning")).toBe("warn");
  });

  it("tracks, counts, and clears extension logs per extension", () => {
    const logs = new ExtensionLogStore();
    logs.push({ extensionId: "ext1", source: "service-worker", level: "error", message: "boom" });
    logs.push({ extensionId: "ext1", source: "load", level: "warn", message: "unknown perm" });
    logs.push({ extensionId: "ext2", source: "popup", level: "log", message: "ready" });

    expect(logs.counts("ext1")).toEqual({ errors: 1, warnings: 1 });
    expect(logs.list()).toHaveLength(3);
    logs.clear("ext1");
    expect(logs.counts("ext1")).toEqual({ errors: 0, warnings: 0 });
    expect(logs.list().map((e) => e.extensionId)).toEqual(["ext2"]);
  });
});

describe("MV3 extension CJS preload shims", () => {
  it("installs commands on both chrome and Chromium 144+'s separate browser object in extension SWs", async () => {
    const extChrome: Record<string, unknown> = { runtime: { id: "ddkjiahejlhfcafbddmgiahcphecmpfh" } };
    const extBrowser: Record<string, unknown> = { runtime: { id: "ddkjiahejlhfcafbddmgiahcphecmpfh" } };
    const ctx = vm.createContext({
      globalThis: { chrome: extChrome, browser: extBrowser },
      process: { type: "service-worker", contextIsolated: false },
    });
    vm.runInContext(EXTENSION_SW_SHIM_CJS, ctx);

    const commands = extBrowser.commands as {
      onCommand: { addListener: (fn: () => void) => void; hasListeners: () => boolean };
      getAll: () => Promise<readonly unknown[]>;
    };
    expect(commands).toBeDefined();
    expect(extChrome.commands).toBe(extBrowser.commands);
    commands.onCommand.addListener(() => undefined);
    expect(commands.onCommand.hasListeners()).toBe(true);
    expect(await commands.getAll()).toEqual([]);

    const webChrome: Record<string, unknown> = {};
    const webCtx = vm.createContext({
      globalThis: { chrome: webChrome },
      location: { href: "https://example.com/" },
      process: { type: "renderer", contextIsolated: false },
    });
    vm.runInContext(EXTENSION_SW_SHIM_CJS, webCtx);
    expect(webChrome.commands).toBeUndefined();
  });

  it("mirrors patched chrome.* APIs onto separate globalThis.browser via contextBridge", () => {
    const fakeTabs = { query: () => Promise.resolve([]) };
    const fakeWindows = { getLastFocused: () => Promise.resolve({}) };
    const extChrome: Record<string, unknown> = {
      runtime: { id: "ddkjiahejlhfcafbddmgiahcphecmpfh" },
      tabs: fakeTabs,
      windows: fakeWindows,
    };
    const extBrowser: Record<string, unknown> = {
      runtime: { id: "ddkjiahejlhfcafbddmgiahcphecmpfh" },
    };
    const ctx = vm.createContext({
      globalThis: { chrome: extChrome, browser: extBrowser },
      process: { type: "service-worker", contextIsolated: true },
      require: (id: string) => {
        expect(id).toBe("electron");
        return {
          contextBridge: {
            executeInMainWorld: ({ func }: { func: () => void }) => func(),
          },
        };
      },
    });
    vm.runInContext(EXTENSION_BROWSER_SYNC_CJS, ctx);
    expect(extBrowser.tabs).toBe(fakeTabs);
    expect(extBrowser.windows).toBe(fakeWindows);
  });

  it("overrides Navigator.prototype userAgent, vendor, and userAgentData in Google auth frame preload", () => {
    class FakeNavigator {}
    const fx = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:146.0) Gecko/20100101 Firefox/146.0";
    const ctx = vm.createContext({
      Navigator: FakeNavigator,
      process: { contextIsolated: false },
    });
    vm.runInContext(buildGoogleAuthUaPreloadCjs(fx), ctx);
    const nav = new FakeNavigator() as unknown as { userAgent: string; vendor: string; userAgentData: unknown };
    expect(nav.userAgent).toBe(fx);
    expect(nav.vendor).toBe("");
    expect(nav.userAgentData).toBeUndefined();
  });

  it("clamps extension popups and created windows inside Context bounds so they never slide under the sidebar", () => {
    const workArea = { x: 0, y: 33, width: 1728, height: 1084 };
    // Pinned Accessibility sidebar occupies x=1420..1728; Context window occupies x=0..1412.
    const contextBounds = { x: 0, y: 33, width: 1412, height: 1083 };

    // A Bitwarden popup trying to open rightward at x=1280 (width 380 -> right 1660) gets clamped inside Context.
    const clampedPopup = clampExtensionPopupPosition(
      { x: 1280, y: 80 },
      { width: 380, height: 600 },
      contextBounds,
      workArea,
    );
    expect(clampedPopup.x).toBe(1412 - 8 - 380);
    expect(clampedPopup.x + 380).toBeLessThanOrEqual(contextBounds.x + contextBounds.width - 8);
    expect(clampedPopup.y).toBe(80);

    // A chrome.windows.create popout without explicit coordinates centers cleanly inside Context (away from sidebar).
    const centered = computeExtensionWindowBounds({ width: 400, height: 600 }, contextBounds, workArea);
    expect(centered.x).toBe(Math.round((1412 - 400) / 2));
    expect(centered.x + centered.width).toBeLessThan(1420);

    // A chrome.windows.create popout requesting left=1500 (under the right sidebar) is clamped inside Context.
    const clampedWin = computeExtensionWindowBounds(
      { left: 1500, top: 100, width: 400, height: 600 },
      contextBounds,
      workArea,
    );
    expect(clampedWin.x).toBe(1412 - 8 - 400);
  });
});
