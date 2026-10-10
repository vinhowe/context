// The last of the script: which of neutron's hubs (main/server.ts). The tests run on a test's own
// data, so :dev only says so; the mode line says dev while the sync is with the dev hub.
import { cmd, emit, k, S } from "./script.ts";

S("Esc Esc; :dev on a test's data: it says the data decides, nothing starts again", k("Escape", "Escape"), cmd("dev"));
S(
  "syncing with the dev hub: the mode line says dev",
  emit("sync:changed", { state: "online", pending: 0, server: "dev" }),
);
S("with prod again: no dev", emit("sync:changed", { state: "online", pending: 0, server: "prod" }));
