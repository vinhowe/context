// The threads gateway, on neutron: `pnpm gateway` serves (systemd: ops/threads-gateway.service),
// `pnpm gateway token <machine>` makes a machine's token (shown once), `pnpm gateway revoke
// <machine>` takes it back. It listens only here (127.0.0.1); Tailscale Funnel puts it on the
// internet. GATEWAY_URL (that public address), GATEWAY_PORT (9432), HUB_URL (the prod hub),
// GATEWAY_TOKENS (the tokens file).
import { homedir } from "node:os";
import { join } from "node:path";
import { HubLog } from "./log";
import { createGateway } from "./server";
import { addToken, removeToken } from "./tokens";

const env = process.env;
const tokens = env.GATEWAY_TOKENS ?? join(homedir(), ".config/threads-gateway/tokens.json");
const [command, name] = process.argv.slice(2);

if (command === "token" && name) {
  console.log(addToken(tokens, name));
} else if (command === "revoke" && name) {
  console.log(removeToken(tokens, name) ? `${name}: taken back` : `${name}: no such machine`);
} else if (command === undefined) {
  const port = Number(env.GATEWAY_PORT ?? 9432);
  const log = new HubLog(env.HUB_URL ?? "http://127.0.0.1:9330");
  const clientDir = join(import.meta.dirname, "client");
  const publicUrl = env.GATEWAY_URL ?? `http://127.0.0.1:${String(port)}`;
  const server = createGateway({ log, tokens, clientDir, publicUrl, say: (line) => console.log(line) });
  server.listen(port, "127.0.0.1", () => console.log(`threads gateway on 127.0.0.1:${String(port)}`));
  process.on("SIGTERM", () => server.close(() => process.exit(0)));
} else {
  console.error("usage: gateway | gateway token <machine> | gateway revoke <machine>");
  process.exit(1);
}
