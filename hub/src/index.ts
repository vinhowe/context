// context-hub on neutron: `pnpm start` (systemd: ops/context-hub.service).
// HUB_DIR (default ~/.local/share/context-hub); HUB_PORT and HUB_HOST override createHub's
// defaults (9330, all interfaces).
import { homedir } from "node:os";
import { join } from "node:path";
import { resolveIssuesDir } from "@context/issues";
import { createHub } from "./hub.ts";

const { HUB_DIR, HUB_PORT, HUB_HOST, ISSUES_DIR } = process.env;
const hub = await createHub({
  dir: HUB_DIR ?? join(homedir(), ".local/share/context-hub"),
  issuesDir: ISSUES_DIR ?? resolveIssuesDir(),
  ...(HUB_PORT ? { port: Number(HUB_PORT) } : {}),
  ...(HUB_HOST ? { host: HUB_HOST } : {}),
});
const stop = () => void hub.close().then(() => process.exit(0));
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
