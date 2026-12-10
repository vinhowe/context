import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { buildGoogleAuthUaPreloadCjs, EXTENSION_BROWSER_SYNC_CJS, EXTENSION_SW_SHIM_CJS } from "./extensions-store.js";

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
});
