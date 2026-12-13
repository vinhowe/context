// Single renderer-side IPC boundary over `window.sidebar`.
// Unwraps Svelte 5 `$state` proxies recursively on every outgoing `send`/`invoke` argument
// (including `sidebar.browser.*`) before crossing Electron's `contextBridge` structured-clone
// boundary, while preserving binary payloads (`Uint8Array`, `ArrayBuffer`, `Blob`, `Date`) and
// passing `on*` push listener callbacks through untouched.
import type { SidebarApi } from "../../../preload/index";

/**
 * Recursively strip Proxy wrappers (such as Svelte 5 `$state` proxies) into structured-clone-safe
 * plain data, preserving binary views and built-in structured-clone types.
 */
export function toPlainClone<T>(value: T): T {
  if (value === null || typeof value !== "object") return value;
  if (
    ArrayBuffer.isView(value) ||
    value instanceof ArrayBuffer ||
    value instanceof Date ||
    (typeof Blob !== "undefined" && value instanceof Blob)
  ) {
    return value;
  }
  if (Array.isArray(value)) {
    return (value as readonly unknown[]).map((item) => toPlainClone(item)) as unknown as T;
  }
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (entry === undefined || typeof entry === "function" || typeof entry === "symbol") continue;
    out[key] = toPlainClone(entry);
  }
  return out as T;
}

function wrapMember(owner: Record<string, unknown>, prop: string | symbol): unknown {
  const member: unknown = Reflect.get(owner, prop);
  if (typeof member !== "function") return member;
  const fn = member as (...args: unknown[]) => unknown;
  if (typeof prop === "string" && prop.startsWith("on")) {
    return fn.bind(owner);
  }
  return (...args: unknown[]) =>
    fn.apply(
      owner,
      args.map((arg) => toPlainClone(arg)),
    );
}

function wrapIpcNamespace<T extends object>(readRaw: () => T): T {
  const browserProxy = new Proxy(
    {},
    {
      get(_target, prop): unknown {
        const rawParent = readRaw() as Record<string, unknown>;
        const rawBrowser = rawParent.browser as Record<string, unknown> | undefined;
        if (!rawBrowser) return undefined;
        return wrapMember(rawBrowser, prop);
      },
    },
  );

  return new Proxy({} as T, {
    get(_target, prop): unknown {
      if (prop === "browser") return browserProxy;
      const raw = readRaw() as Record<string, unknown>;
      return wrapMember(raw, prop);
    },
  });
}

/**
 * Canonical renderer IPC handle. Always import `sidebar` from `$lib/ipc` instead of accessing
 * `window.sidebar` directly (enforced by `invariant/no-raw-window-sidebar`).
 */
export const sidebar: SidebarApi = wrapIpcNamespace(() => window.sidebar);
