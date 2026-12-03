import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import {
  buildLaunchAttempts,
  launchBrowser,
  parseShotArgs,
  startTargetServer,
  stopChild,
  type BrowserLaunchAttempt,
} from "./shot.ts";

function withTempDir(fn: (dir: string) => void | Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "shot-test-"));
  return Promise.resolve(fn(dir)).finally(() => {
    rmSync(dir, { recursive: true, force: true });
  });
}

function makeExe(path: string): void {
  writeFileSync(path, "#!/bin/sh\nexit 0\n");
  chmodSync(path, 0o755);
}

void test("parseShotArgs parses flags and rejects missing target or --help", () => {
  assert.equal(parseShotArgs(["--help"]), null);
  assert.equal(parseShotArgs(["-h"]), null);
  assert.equal(parseShotArgs(["--light"]), null);

  const opts = parseShotArgs([
    "canvas",
    "--hash",
    "#board/1",
    "--keys",
    "],n",
    "--click",
    "10,20",
    "--click",
    "bad",
    "--selector",
    "canvas",
    "--out",
    "out/test.png",
    "--width",
    "1024",
    "--height",
    "768",
    "--dpr",
    "1",
    "--wait",
    "500",
    "--coarse",
    "--inspect",
    "--light",
  ]);
  assert.ok(opts);
  assert.equal(opts.target, "canvas");
  assert.equal(opts.hash, "#board/1");
  assert.deepEqual(opts.keys, ["]", "n"]);
  assert.deepEqual(opts.clicks, [{ x: 10, y: 20 }]);
  assert.equal(opts.selector, "canvas");
  assert.equal(opts.out, resolve("out/test.png"));
  assert.equal(opts.width, 1024);
  assert.equal(opts.height, 768);
  assert.equal(opts.dpr, 1);
  assert.equal(opts.waitMs, 500);
  assert.equal(opts.coarse, true);
  assert.equal(opts.inspect, true);
  assert.equal(opts.colorScheme, "light");
});

void test("buildLaunchAttempts skips dangling symlinks and orders CHROME_BIN, default, and cached browsers", async () => {
  await withTempDir((dir) => {
    const brokenLink = join(dir, "broken-chrome");
    symlinkSync(join(dir, "does-not-exist"), brokenLink);

    const nonExe = join(dir, "non-exe");
    writeFileSync(nonExe, "#!/bin/sh\n");
    chmodSync(nonExe, 0o644);

    const validChrome = join(dir, "custom-chrome");
    makeExe(validChrome);

    const cacheDir = join(dir, "ms-playwright");
    const hsOld = join(cacheDir, "chromium_headless_shell-1200", "chrome-headless-shell-linux64");
    const hsNew = join(cacheDir, "chromium_headless_shell-1254", "chrome-headless-shell-linux64");
    const fullChr = join(cacheDir, "chromium-1254", "chrome-linux64");
    mkdirSync(hsOld, { recursive: true });
    mkdirSync(hsNew, { recursive: true });
    mkdirSync(fullChr, { recursive: true });
    makeExe(join(hsOld, "chrome-headless-shell"));
    makeExe(join(hsNew, "chrome-headless-shell"));
    makeExe(join(fullChr, "chrome"));

    const brokenAttempts = buildLaunchAttempts({ CHROME_BIN: brokenLink }, cacheDir);
    assert.equal(
      brokenAttempts.some((a) => a.executablePath === brokenLink),
      false,
    );

    const nonExeAttempts = buildLaunchAttempts({ CHROME_BIN: nonExe }, cacheDir);
    assert.equal(
      nonExeAttempts.some((a) => a.executablePath === nonExe),
      false,
    );

    const allAttempts = buildLaunchAttempts({ CHROME_BIN: validChrome }, cacheDir);
    const [first, second, third] = allAttempts;
    assert.ok(first && second && third);
    assert.equal(first.executablePath, validChrome);
    assert.deepEqual(first.extraArgs, []);
    assert.equal(second.executablePath, validChrome);
    assert.deepEqual(second.extraArgs, ["--no-sandbox"]);
    // Playwright default + modern cached Chromium must precede system Chrome fallbacks.
    assert.equal(third.executablePath, undefined);

    const cachedExes = allAttempts
      .map((a) => a.executablePath)
      .filter((p): p is string => Boolean(p?.startsWith(cacheDir)));
    assert.deepEqual(cachedExes, [
      join(hsNew, "chrome-headless-shell"),
      join(hsNew, "chrome-headless-shell"),
      join(hsOld, "chrome-headless-shell"),
      join(hsOld, "chrome-headless-shell"),
      join(fullChr, "chrome"),
      join(fullChr, "chrome"),
    ]);
    const firstCachedIdx = allAttempts.findIndex((a) => a.executablePath === join(hsNew, "chrome-headless-shell"));
    const firstSystemIdx = allAttempts.findIndex(
      (a) => a.executablePath === "/usr/local/bin/google-chrome" || a.executablePath === "/usr/bin/google-chrome",
    );
    if (firstSystemIdx !== -1) assert.ok(firstCachedIdx < firstSystemIdx);
  });
});

void test("launchBrowser falls back when earlier candidates fail and passes WebGPU args", async () => {
  const seen: { executablePath?: string; args?: string[] }[] = [];
  const fakeBrowser = {
    newPage: () => Promise.reject(new Error("unused")),
    close: () => Promise.resolve(),
  };
  const fakePw = {
    chromium: {
      launch: (opts: { headless: boolean; executablePath?: string; args?: string[] }) => {
        seen.push({ executablePath: opts.executablePath, args: opts.args });
        if (opts.executablePath === "/bad/chrome") return Promise.reject(new Error("missing target"));
        return Promise.resolve(fakeBrowser);
      },
    },
  };
  const attempts: BrowserLaunchAttempt[] = [
    { executablePath: "/bad/chrome", extraArgs: [] },
    { executablePath: "/good/headless-shell", extraArgs: ["--no-sandbox"] },
  ];
  const browser = await launchBrowser(fakePw, attempts);
  assert.equal(browser, fakeBrowser);
  assert.equal(seen.length, 2);
  assert.ok(seen[1]?.args?.includes("--enable-unsafe-webgpu"));
  assert.ok(seen[1]?.args?.includes("--use-angle=swiftshader"));
  assert.ok(seen[1]?.args?.includes("--no-sandbox"));

  await assert.rejects(
    () => launchBrowser(fakePw, [{ executablePath: "/bad/chrome", extraArgs: [] }]),
    /Failed to launch Chromium/,
  );
});

void test("startTargetServer rejects unknown targets, passes through URLs, and cleans up on timeout", async () => {
  const direct = await startTargetServer("http://127.0.0.1:9999/", process.cwd());
  assert.deepEqual(direct, { url: "http://127.0.0.1:9999/", child: null });

  await assert.rejects(() => startTargetServer("bogus", process.cwd()), /unknown shot target/);
  await assert.rejects(() => startTargetServer("canvas", process.cwd(), 50), /timed out waiting/);
  await stopChild(null);
});

void test("stopChild terminates a detached child process group", async () => {
  const proc = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
    detached: true,
    stdio: "ignore",
  });
  assert.ok(proc.pid);
  await stopChild(proc);
  assert.ok(proc.exitCode !== null || proc.signalCode !== null);
});
