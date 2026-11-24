// The renderer's pages, from app://sidebar/: a standard, secure origin, as the store needs (OPFS
// and the shared worker its windows share don't work from file://: docs/livestore.md). In dev,
// electron-vite's server instead.
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { net, protocol, type CustomScheme } from "electron";

export const APP_SCHEME: CustomScheme = {
  scheme: "app",
  privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, codeCache: true },
};

/** The page every window loads (a window of its own adds its hash). */
export function pageUrl(): string {
  return process.env.ELECTRON_RENDERER_URL ?? "app://sidebar/index.html";
}

/** app://sidebar/<path>: the renderer's build in `here`'s ../renderer, and nothing outside it. */
export function servePages(here: string): void {
  const root = resolve(here, "../renderer");
  protocol.handle("app", (req) => {
    const file = resolve(join(root, decodeURIComponent(new URL(req.url).pathname)));
    if (relative(root, file).startsWith("..")) return new Response("not here", { status: 404 });
    return net.fetch(pathToFileURL(file).toString());
  });
}
