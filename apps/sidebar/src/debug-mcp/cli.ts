// Executable MCP stdio entrypoint for Context.app's always-on Unix-socket debug daemon.
// Run via `scripts/context-debug-mcp.sh` or `pnpm -C apps/sidebar debug-mcp`.
import { ContextDebugClient } from "./client";
import { ContextDebugMcpServer } from "./server";

const client = new ContextDebugClient();
const server = new ContextDebugMcpServer(client);

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    client.close();
    process.exit(0);
  });
}

await server.serveStdio(process.stdin, process.stdout);
