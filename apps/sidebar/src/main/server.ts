// Where this Mac's sidebar keeps what's its own (assets, usage, what's kept of the screen), and the
// hub / canvas server it syncs with (configured via SIDEBAR_HUB and CANVAS_SERVER_URL, e.g. in
// ~/.context.env). A test's data dir (SIDEBAR_DATA) is a place of its own.
import { hostname } from "node:os";
import { join } from "node:path";
import type { StoreOptions } from "$shared/ipc";

const DEFAULT_HUB = "";
const DEFAULT_CANVAS_SERVER = "";

export interface Place {
  /** A test's data dir (SIDEBAR_DATA). */
  test: boolean;
  /** The assets, and what's kept of the screen. */
  data: string;
  usage: string;
  /** "" for none. */
  hub: string;
  /** Canvas HTTP origin ("" for none). */
  canvasServer: string;
}

export function placeOf(dirs: { userData: string; logs: string }, env = process.env): Place {
  const test = env.SIDEBAR_DATA;
  if (test) {
    return {
      test: true,
      data: test,
      usage: join(test, "usage"),
      hub: env.SIDEBAR_HUB ?? "",
      canvasServer: env.CANVAS_SERVER_URL ?? "",
    };
  }
  return {
    test: false,
    data: dirs.userData,
    usage: join(dirs.logs, "usage"),
    hub: env.SIDEBAR_HUB ?? DEFAULT_HUB,
    canvasServer: env.CANVAS_SERVER_URL ?? DEFAULT_CANVAS_SERVER,
  };
}

/** This device's name: the store's client, and what its facts say they came from. */
export const deviceName = (): string => hostname().replace(/\.local$/, "");

/** Where the renderer's store keeps the log, and the hub it syncs with (docs/livestore.md). The
 *  real store is named "prod" (from when there were two hubs): the page's storage is under it. */
export function storeOptions(device: string, place: Place): StoreOptions {
  return {
    device,
    store: place.test ? "test" : "prod",
    hub: place.hub || null,
    canvasServer: place.canvasServer || null,
    storage: "opfs",
  };
}
