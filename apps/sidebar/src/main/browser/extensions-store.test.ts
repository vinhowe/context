import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ExtensionLogStore,
  extensionIdFromUrl,
  inspectUnpackedManifest,
  loadUnpackedPaths,
  normalizeLogLevel,
  parseExtensionIdInput,
  parseLoadWarning,
  saveUnpackedPaths,
} from "./extensions-store.js";

describe("browser extensions-store helpers", () => {
  let dir = "";

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ctx-ext-store-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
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
    expect(inspectUnpackedManifest(dir)).toEqual({
      ok: true,
      name: "Demo Ext",
      version: "1.2.3",
      manifestVersion: 3,
      hasBackgroundSw: true,
      hasPopup: true,
      hasOptions: true,
    });
  });

  it("persists and deduplicates unpacked extension paths", () => {
    const extA = join(dir, "ext-a");
    const extB = join(dir, "ext-b");
    saveUnpackedPaths(dir, [extA, extB, extA]);
    expect(loadUnpackedPaths(dir)).toEqual([extA, extB]);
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
