import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  systemPreferences: { askForMediaAccess: vi.fn().mockResolvedValue(true) },
}));

const { BrowserPermissionStore, originOfUrl, permissionDetail } = await import("./permissions.js");

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "browser-perms-"));
  temps.push(dir);
  return dir;
}

describe("BrowserPermissionStore", () => {
  it("persists per-origin allow/block decisions and resets cleanly", () => {
    const dir = makeDir();
    const store = new BrowserPermissionStore(dir);
    expect(store.getDecision("https://meet.google.com", "media")).toBeNull();
    store.setDecision("https://meet.google.com", "media", "allow");
    store.setDecision("https://example.com", "notifications", "block");

    const reloaded = new BrowserPermissionStore(dir);
    expect(reloaded.getDecision("https://meet.google.com", "media")).toBe("allow");
    expect(reloaded.getDecision("https://example.com", "notifications")).toBe("block");

    reloaded.setDecision("https://meet.google.com", "media", "reset");
    expect(reloaded.getDecision("https://meet.google.com", "media")).toBeNull();
    expect(reloaded.listForOrigin("https://meet.google.com")).toEqual([]);
  });

  it("classifies site security and revokes self-signed certificate overrides", () => {
    const store = new BrowserPermissionStore(makeDir());
    expect(store.securityFor("https://github.com")).toBe("secure");
    expect(store.securityFor("http://localhost:3000")).toBe("insecure");
    expect(store.securityFor("chrome-extension://abcdefghijklmnopabcdefghijklmnop/popup.html")).toBe("internal");

    store.allowCertHost("localhost:8443");
    expect(store.securityFor("https://localhost:8443/app")).toBe("cert-override");
    store.revokeCertHost("localhost:8443");
    expect(store.securityFor("https://localhost:8443/app")).toBe("secure");
  });

  it("extracts valid origins and describes permission details", () => {
    expect(originOfUrl("https://example.com/a/b")).toBe("https://example.com");
    expect(originOfUrl("about:blank")).toBeNull();
    expect(permissionDetail("media", ["video", "audio"])).toContain("camera and microphone");
  });
});
