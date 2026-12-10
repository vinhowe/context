// macOS default web browser registration helpers and early-launch URL/HTML file router.
import { app, type Event } from "electron";
import { extname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { BrowserActionResult } from "../../shared/browser-ipc.js";

const HTML_EXTENSIONS = new Set([".html", ".htm", ".xhtml", ".shtml", ".xht"]);

function collectParsed(rawList: unknown, parse: (raw: string) => string | null): string[] {
  if (!Array.isArray(rawList)) return [];
  const out: string[] = [];
  for (const raw of rawList) {
    const parsed = typeof raw === "string" ? parse(raw) : null;
    if (parsed) out.push(parsed);
  }
  return out;
}

interface EarlyLinksBridge {
  drain: () => { urls?: unknown; files?: unknown };
}

interface GlobalWithEarlyLinks {
  __contextEarlyLinks?: EarlyLinksBridge;
}

export interface DefaultBrowserResult extends BrowserActionResult {
  readonly isDefault: boolean;
}

export interface ProtocolClientApp {
  isDefaultProtocolClient(protocol: string): boolean;
  setAsDefaultProtocolClient(protocol: string): boolean;
}

export interface OpenEventEmitter {
  on(event: "open-url", listener: (event: Event, url: string) => void): unknown;
  on(event: "open-file", listener: (event: Event, filePath: string) => void): unknown;
}

/** Accept only standard http(s) web URLs from OS open-url / argv dispatch. */
export function parseExternalWebUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.href;
  } catch {
    return null;
  }
}

/** Convert a local HTML document path from OS open-file into a file:// URL. */
export function parseExternalHtmlFile(filePath: string): string | null {
  const trimmed = filePath.trim();
  if (!trimmed) return null;
  if (!HTML_EXTENSIONS.has(extname(trimmed).toLowerCase())) return null;
  return pathToFileURL(resolve(trimmed)).href;
}

/** Extract http(s) URLs passed via argv (e.g. second-instance or CLI launch). */
export function extractArgvOpenTargets(argv: readonly string[]): string[] {
  const targets: string[] = [];
  for (const arg of argv) {
    if (!arg || arg.startsWith("-")) continue;
    const url = parseExternalWebUrl(arg);
    if (url) targets.push(url);
  }
  return targets;
}

export function isDefaultWebBrowser(client: ProtocolClientApp = app): boolean {
  try {
    return client.isDefaultProtocolClient("http") && client.isDefaultProtocolClient("https");
  } catch {
    return false;
  }
}

export function setAsDefaultWebBrowser(client: ProtocolClientApp = app): DefaultBrowserResult {
  try {
    const httpOk = client.setAsDefaultProtocolClient("http");
    const httpsOk = client.setAsDefaultProtocolClient("https");
    const isDefault = isDefaultWebBrowser(client);
    if (!httpOk || !httpsOk) {
      return {
        ok: false,
        isDefault,
        error:
          "Could not register Context as the default browser. Open System Settings -> Desktop & Dock -> Default web browser.",
      };
    }
    return { ok: true, isDefault };
  } catch (err) {
    return {
      ok: false,
      isDefault: isDefaultWebBrowser(client),
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Buffers OS `open-url` and `open-file` events fired before Electron finishes booting,
 * drains any events captured by `Context.app`'s bootstrap shim, and routes them into
 * the embedded browser once ready.
 */
export class ExternalUrlRouter {
  private readonly pending: string[] = [];
  private openTarget: ((url: string) => void) | null = null;

  constructor(emitter: OpenEventEmitter = app, initialArgv: readonly string[] = process.argv.slice(1)) {
    this.drainBootstrapLinks();
    for (const url of extractArgvOpenTargets(initialArgv)) this.enqueue(url);
    emitter.on("open-url", (event, url) => {
      const parsed = parseExternalWebUrl(url);
      if (!parsed) return;
      event.preventDefault();
      this.enqueue(parsed);
    });
    emitter.on("open-file", (event, filePath) => {
      const parsed = parseExternalHtmlFile(filePath);
      if (!parsed) return;
      event.preventDefault();
      this.enqueue(parsed);
    });
  }

  attach(openTarget: (url: string) => void): void {
    this.openTarget = openTarget;
    for (const url of this.pending.splice(0)) openTarget(url);
  }

  handleSecondInstance(argv: readonly string[]): boolean {
    const urls = extractArgvOpenTargets(argv);
    for (const url of urls) this.enqueue(url);
    return urls.length > 0;
  }

  private enqueue(url: string): void {
    if (this.openTarget) this.openTarget(url);
    else this.pending.push(url);
  }

  private drainBootstrapLinks(): void {
    const holder = globalThis as GlobalWithEarlyLinks;
    const bridge = holder.__contextEarlyLinks;
    if (!bridge || typeof bridge.drain !== "function") return;
    delete holder.__contextEarlyLinks;
    const drained = bridge.drain();
    this.pending.push(
      ...collectParsed(drained.urls, parseExternalWebUrl),
      ...collectParsed(drained.files, parseExternalHtmlFile),
    );
  }
}
