// note-hub on neutron: `pnpm start` (systemd: ops/note-hub.service).
// HUB_DIR (default ~/.local/share/note-hub), HUB_PORT (9330), HUB_HOST (0.0.0.0).
import { homedir } from "node:os";
import { join } from "node:path";
import { createHub } from "./hub.js";

const dir = process.env.HUB_DIR ?? join(homedir(), ".local/share/note-hub");
const hub = await createHub({ dir, port: Number(process.env.HUB_PORT ?? 9330), host: process.env.HUB_HOST ?? "0.0.0.0" });
const stop = () => void hub.close().then(() => process.exit(0));
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
