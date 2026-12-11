import { createRequire } from "node:module";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { fetchRemoteSessionState, resolveRemoteWebSocketConnectionUrl } from "@t3tools/client-runtime/authorization";
import { orchestrationProtocolCompatibilityError } from "@t3tools/client-runtime/connection";
import { fetchRemoteEnvironmentDescriptor } from "@t3tools/client-runtime/environment";
import { ClientCapabilities } from "@t3tools/client-runtime/platform";
import {
  ORCHESTRATION_PROTOCOL_QUERY_PARAM,
  ORCHESTRATION_PROTOCOL_VERSION,
  PRIMARY_LOCAL_ENVIRONMENT_ID,
  WS_METHODS,
  WsRpcGroup,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { FetchHttpClient } from "effect/http";
import * as Layer from "effect/Layer";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as Socket from "effect/socket/Socket";
import { describe, expect, it } from "vitest";

import { LocalT3Server, resolveT3VersionFromLauncher } from "./localServer";

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const SIDEBAR_PKG = join(REPO_ROOT, "apps/sidebar/package.json");

function resolveInstalledT3Launcher(): string {
  const req = createRequire(SIDEBAR_PKG);
  const pkgPath = req.resolve("t3/package.json");
  return join(dirname(pkgPath), "bin", "t3.mjs");
}

function mkScratchDir(prefix: string): string {
  const base = process.platform === "linux" ? join(homedir(), ".cache", "tmp") : tmpdir();
  mkdirSync(base, { recursive: true });
  return mkdtempSync(join(base, prefix));
}

function runWsContractCheck(wsUrl: string): Promise<{ readonly cwd: string }> {
  const socketLayer = Socket.layerWebSocket(wsUrl).pipe(Layer.provide(Socket.layerWebSocketConstructorGlobal));
  const protocolLayer = RpcClient.layerProtocolSocket().pipe(
    Layer.provide(Layer.mergeAll(socketLayer, RpcSerialization.layerJson)),
  );
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const client = yield* RpcClient.make(WsRpcGroup);
        yield* client[WS_METHODS.serverProbe]({});
        const config = yield* client[WS_METHODS.serverGetConfig]({});
        return { cwd: config.cwd };
      }),
    ).pipe(Effect.provide(protocolLayer)),
  );
}

describe("t3 real-binary contract smoke", () => {
  it("boots pinned t3 binary via --bootstrap-fd 3 and completes descriptor, auth, and WS RPC handshakes", async () => {
    const launcherPath = resolveInstalledT3Launcher();
    const version = resolveT3VersionFromLauncher(launcherPath);
    const t3Home = mkScratchDir("agents-t3-smoke-");
    const logs: string[] = [];
    const server = new LocalT3Server({
      t3LauncherPath: launcherPath,
      t3Version: version,
      t3Home,
      runtimeHome: process.env.T3_SMOKE_RUNTIME_HOME ?? join(homedir(), ".t3"),
      log: (line) => logs.push(line),
    });

    try {
      await server.start();
      const bootstraps = server.getBootstraps();
      expect(bootstraps).toHaveLength(1);
      const primary = bootstraps[0];
      expect(primary?.id).toBe(PRIMARY_LOCAL_ENVIRONMENT_ID);
      if (!primary?.httpBaseUrl || !primary.wsBaseUrl) {
        throw new Error(`Missing loopback URLs in bootstrap: ${JSON.stringify(primary)}`);
      }

      const httpLayer = Layer.mergeAll(
        FetchHttpClient.layer,
        Layer.succeed(
          ClientCapabilities.AnalyticsDevice,
          ClientCapabilities.AnalyticsDevice.of({ id: Effect.succeedNone }),
        ),
      );

      const descriptor = await Effect.runPromise(
        fetchRemoteEnvironmentDescriptor({ httpBaseUrl: primary.httpBaseUrl }).pipe(Effect.provide(httpLayer)),
      );
      expect(descriptor.environmentId.length).toBeGreaterThan(0);
      expect(orchestrationProtocolCompatibilityError(descriptor)).toBeNull();

      const bearerToken = await server.getBearerToken();
      expect(bearerToken.length).toBeGreaterThan(0);

      const session = await Effect.runPromise(
        fetchRemoteSessionState({ httpBaseUrl: primary.httpBaseUrl, bearerToken }).pipe(Effect.provide(httpLayer)),
      );
      expect(session.authenticated).toBe(true);

      const rawWsUrl = await Effect.runPromise(
        resolveRemoteWebSocketConnectionUrl({
          httpBaseUrl: primary.httpBaseUrl,
          wsBaseUrl: primary.wsBaseUrl,
          bearerToken,
          clientMetadata: { label: "Context Agents Smoke", deviceType: "desktop", surface: "desktop" },
          connectionMethod: "direct",
        }).pipe(Effect.provide(httpLayer)),
      );
      const wsUrl = new URL(rawWsUrl);
      wsUrl.searchParams.set(ORCHESTRATION_PROTOCOL_QUERY_PARAM, String(ORCHESTRATION_PROTOCOL_VERSION));

      const config = await runWsContractCheck(wsUrl.toString());
      expect(config.cwd.length).toBeGreaterThan(0);
    } finally {
      await server.stop();
      rmSync(t3Home, { recursive: true, force: true });
    }
  });
});
