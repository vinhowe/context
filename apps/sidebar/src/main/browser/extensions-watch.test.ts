import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { EXTENSION_SW_SHIM_CJS } from "./extensions-store.js";

describe("EXTENSION_SW_SHIM_CJS", () => {
  it("installs chrome.commands as pure CommonJS inside chrome-extension:// contexts only", async () => {
    const extChrome: Record<string, unknown> = {};
    const extCtx = vm.createContext({
      globalThis: {} as Record<string, unknown>,
      location: { href: "chrome-extension://ddkjiahejlhfcafbddmgiahcphecmpfh/js/background.js" },
      process: { contextIsolated: false },
      require: () => {
        throw new Error("should not call require when not isolated");
      },
    });
    (extCtx.globalThis as Record<string, unknown>).chrome = extChrome;
    vm.runInContext(EXTENSION_SW_SHIM_CJS, extCtx);

    const commands = extChrome.commands as {
      onCommand: { addListener: (fn: () => void) => void; hasListeners: () => boolean };
      getAll: () => Promise<readonly unknown[]>;
    };
    expect(commands).toBeDefined();
    commands.onCommand.addListener(() => undefined);
    expect(commands.onCommand.hasListeners()).toBe(true);
    expect(await commands.getAll()).toEqual([]);

    const webChrome: Record<string, unknown> = {};
    const webCtx = vm.createContext({
      globalThis: { chrome: webChrome },
      location: { href: "https://example.com/" },
      process: { contextIsolated: false },
    });
    vm.runInContext(EXTENSION_SW_SHIM_CJS, webCtx);
    expect(webChrome.commands).toBeUndefined();
  });

  it("uses contextBridge.executeInMainWorld when contextIsolated is true", () => {
    const extChrome: Record<string, unknown> = {};
    let executedInMain = false;
    const ctx = vm.createContext({
      globalThis: { chrome: extChrome },
      location: { href: "chrome-extension://ddkjiahejlhfcafbddmgiahcphecmpfh/js/background.js" },
      process: { contextIsolated: true },
      require: (id: string) => {
        expect(id).toBe("electron");
        return {
          contextBridge: {
            executeInMainWorld: ({ func }: { func: () => void }) => {
              executedInMain = true;
              func();
            },
          },
        };
      },
    });
    vm.runInContext(EXTENSION_SW_SHIM_CJS, ctx);
    expect(executedInMain).toBe(true);
    expect(extChrome.commands).toBeDefined();
  });
});
