import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  app: { exit: vi.fn(), relaunch: vi.fn() },
  ipcMain: { handle: vi.fn(), on: vi.fn() },
  webContents: { getAllWebContents: () => [] },
}));

import { applyRendererHotReload, canHotReloadUpdate, parsePendingUpdate, type RunningBuild } from "./update.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "context-update-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("staged update hot-reload primitives", () => {
  it("detects renderer-only updates strictly by matching runtimeHash", () => {
    const running: RunningBuild = { commit: "aaa", branch: "main", dirty: false, runtimeHash: "h1234567890abcde" };
    const rendererOnly = parsePendingUpdate({
      sha: "bbb",
      subject: "ui tweak",
      builtAt: "2026-12-11T00:00:00Z",
      runtimeHash: "h1234567890abcde",
    });
    const mainChanged = parsePendingUpdate({
      sha: "ccc",
      subject: "main tweak",
      builtAt: "2026-12-11T00:01:00Z",
      runtimeHash: "differenthash000",
    });
    const noHash = parsePendingUpdate({
      sha: "ddd",
      subject: "legacy build",
      builtAt: "2026-12-11T00:02:00Z",
    });

    expect(canHotReloadUpdate(running, rendererOnly)).toBe(true);
    expect(canHotReloadUpdate(running, mainChanged)).toBe(false);
    expect(canHotReloadUpdate(running, noHash)).toBe(false);
    expect(canHotReloadUpdate({ ...running, runtimeHash: null }, rendererOnly)).toBe(false);
    expect(canHotReloadUpdate(running, null)).toBe(false);
  });

  it("atomically swaps out.next/renderer into out/renderer, updates out/update.json, and leaves out/main intact", () => {
    const root = makeTempDir();
    mkdirSync(join(root, "out", "main"), { recursive: true });
    mkdirSync(join(root, "out", "renderer"), { recursive: true });
    mkdirSync(join(root, "out.next", "renderer"), { recursive: true });
    writeFileSync(join(root, "out", "main", "index.js"), "main-v1");
    writeFileSync(join(root, "out", "renderer", "index.html"), "renderer-v1");
    writeFileSync(join(root, "out.next", "renderer", "index.html"), "renderer-v2");
    writeFileSync(
      join(root, "out.next", "update.json"),
      JSON.stringify({ sha: "bbb", subject: "ui", builtAt: "2026-12-11T00:00:00Z", runtimeHash: "same" }),
    );

    applyRendererHotReload(root);

    expect(readFileSync(join(root, "out", "renderer", "index.html"), "utf8")).toBe("renderer-v2");
    expect(readFileSync(join(root, "out", "main", "index.js"), "utf8")).toBe("main-v1");
    expect(JSON.parse(readFileSync(join(root, "out", "update.json"), "utf8"))).toMatchObject({
      sha: "bbb",
      runtimeHash: "same",
    });
    expect(existsSync(join(root, "out.next"))).toBe(false);
  });
});
