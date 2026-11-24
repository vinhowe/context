// The last of the script: which of neutron's hubs (main/server.ts). The tests run on a test's own
// data, so :dev only says so; the mode line says dev while the sync is with the dev hub (main says
// which, when the page opens: a test's own data is on neither).
import { cmd, js, k, S } from "./script.ts";

S("Esc Esc; :dev on a test's data: it says the data decides, nothing starts again", k("Escape", "Escape"), cmd("dev"));
S("on a test's own hub: the mode line doesn't say dev", js("0"));
S("nor prod", js("0"));
