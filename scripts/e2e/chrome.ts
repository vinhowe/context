import { execFileSync } from "node:child_process";
import { accessSync, constants, existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const WEBGPU_LAUNCH_ARGS = [
  "--enable-unsafe-webgpu",
  "--use-gl=angle",
  "--use-angle=swiftshader",
  "--enable-features=Vulkan",
] as const;

let cachedChromeBin: { key: string; bin: string } | null = null;

export function isExecutableFile(filePath: string): boolean {
  try {
    const resolved = realpathSync(filePath);
    if (!statSync(resolved).isFile()) return false;
    accessSync(resolved, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function isWorkingChrome(binPath: string): boolean {
  if (!isExecutableFile(binPath)) return false;
  try {
    execFileSync(binPath, ["--version"], { timeout: 3000, stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

export function findPlaywrightChrome(cacheDir: string): string[] {
  if (!existsSync(cacheDir)) return [];
  const entries = readdirSync(cacheDir);
  const pick = (prefix: string, rel: string): string[] =>
    entries
      .filter((n) => n.startsWith(prefix))
      .sort((a, b) => (Number(b.slice(prefix.length)) || 0) - (Number(a.slice(prefix.length)) || 0))
      .map((n) => join(cacheDir, n, rel));
  return [
    ...pick("chromium_headless_shell-", "chrome-headless-shell-linux64/chrome-headless-shell"),
    ...pick("chromium-", "chrome-linux64/chrome"),
  ];
}

export function resolveChromeBin(): string {
  const envBin = process.env.CHROME_BIN?.trim() ?? "";
  const pwDir = process.env.PLAYWRIGHT_BROWSERS_PATH ?? join(homedir(), ".cache/ms-playwright");
  const key = `${envBin}\0${pwDir}`;
  if (cachedChromeBin?.key === key) return cachedChromeBin.bin;

  const candidates = [
    ...(envBin ? [envBin] : []),
    "/usr/local/bin/google-chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    ...findPlaywrightChrome(pwDir),
  ];
  const found = candidates.find(isWorkingChrome);
  if (!found) throw new Error(`No working Chrome/Chromium binary found (tried: ${candidates.join(", ")})`);
  cachedChromeBin = { key, bin: found };
  return found;
}
