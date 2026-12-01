/**
 * Electron main-process SSH gateway backed directly by T3 Code's `@t3tools/ssh` package:
 * discovers hosts from `~/.ssh/config`, resolves aliases, starts/reuses remote `t3` servers over
 * SSH with local loopback port forwarding, and performs loopback environment auth calls.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { bootstrapRemoteBearerSession, fetchRemoteSessionState } from "@t3tools/client-runtime/authorization";
import { fetchRemoteEnvironmentDescriptor } from "@t3tools/client-runtime/environment";
import type {
  AuthAccessTokenResult,
  AuthSessionState,
  DesktopDiscoveredSshHost,
  DesktopSshEnvironmentBootstrap,
  DesktopSshEnvironmentTarget,
  DesktopSshPasswordPromptRequest,
  ExecutionEnvironmentDescriptor,
} from "@t3tools/contracts";
import * as NetService from "@t3tools/shared/Net";
import * as SshAuth from "@t3tools/ssh/auth";
import { resolveSshTarget } from "@t3tools/ssh/command";
import { discoverSshHosts } from "@t3tools/ssh/config";
import { SshPasswordPromptError } from "@t3tools/ssh/errors";
import * as SshTunnel from "@t3tools/ssh/tunnel";
import type * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import { FetchHttpClient, type HttpClient } from "effect/http";

import { T3_SERVER_VERSION } from "./localServer";

const PROMPT_TIMEOUT_MS = 120_000;

export interface SshServiceOptions {
  readonly launcherIdPath: string;
  readonly onPasswordPrompt?: ((request: DesktopSshPasswordPromptRequest) => void) | undefined;
  readonly onPasswordPromptSettled?: ((requestId: string) => void) | undefined;
}

function readOrCreateLauncherId(filePath: string): string | null {
  try {
    const existing = readFileSync(filePath, "utf8").trim();
    if (/^[0-9a-f]{32}$/u.test(existing)) return existing;
  } catch {
    // Not created yet.
  }
  try {
    const id = randomUUID().replace(/-/g, "");
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(filePath, `${id}\n`, "utf8");
    return id;
  } catch {
    return null;
  }
}

interface PendingPrompt {
  readonly finish: (password: string | null) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

export class AgentsSshService {
  private readonly pending = new Map<string, PendingPrompt>();
  private readonly options: SshServiceOptions;
  private readonly runtime: ManagedRuntime.ManagedRuntime<
    | SshTunnel.SshEnvironmentManager
    | NodeServices.NodeServices
    | Digest.Digest
    | SecureRandom.SecureRandom
    | HttpClient.HttpClient
    | NetService.NetService
    | SshAuth.SshPasswordPrompt,
    unknown
  >;

  constructor(options: SshServiceOptions) {
    this.options = options;
    const launcherId = readOrCreateLauncherId(options.launcherIdPath);
    const promptLayer = Layer.succeed(
      SshAuth.SshPasswordPrompt,
      SshAuth.SshPasswordPrompt.of({
        isAvailable: Boolean(options.onPasswordPrompt),
        request: (req) => this.requestPassword(req),
      }),
    );
    const baseLayer = Layer.mergeAll(
      NodeServices.layer,
      NodeCrypto.layer,
      SecureRandom.layerWebCrypto,
      FetchHttpClient.layer,
      NetService.layer,
      promptLayer,
    );
    const sshLayer = SshTunnel.SshEnvironmentManager.layer({
      resolveCliRunner: Effect.succeed({ archiveVersion: T3_SERVER_VERSION }),
      resolveLauncherId: Effect.succeed(launcherId),
    }).pipe(Layer.provideMerge(baseLayer));
    this.runtime = ManagedRuntime.make(sshLayer);
  }

  discoverHosts(): Promise<readonly DesktopDiscoveredSshHost[]> {
    return this.runtime.runPromise(discoverSshHosts({}));
  }

  resolveHost(alias: string): Promise<DesktopSshEnvironmentTarget> {
    return this.runtime.runPromise(resolveSshTarget(alias.trim()));
  }

  ensureEnvironment(
    target: DesktopSshEnvironmentTarget,
    options?: { readonly issuePairingToken?: boolean },
  ): Promise<DesktopSshEnvironmentBootstrap> {
    return this.runtime.runPromise(
      // eslint-disable-next-line @typescript-eslint/no-unsafe-class-instance-assignment -- upstream Effect ServiceMap tag type triggers false positive against ManagedRuntime requirements
      SshTunnel.SshEnvironmentManager.pipe(Effect.flatMap((manager) => manager.ensureEnvironment(target, options))),
    );
  }

  disconnectEnvironment(target: DesktopSshEnvironmentTarget): Promise<void> {
    return this.runtime.runPromise(
      // eslint-disable-next-line @typescript-eslint/no-unsafe-class-instance-assignment -- upstream Effect ServiceMap tag type triggers false positive against ManagedRuntime requirements
      SshTunnel.SshEnvironmentManager.pipe(Effect.flatMap((manager) => manager.disconnectEnvironment(target))),
    );
  }

  fetchDescriptor(httpBaseUrl: string): Promise<ExecutionEnvironmentDescriptor> {
    return this.runtime.runPromise(fetchRemoteEnvironmentDescriptor({ httpBaseUrl }));
  }

  bootstrapBearerSession(httpBaseUrl: string, credential: string): Promise<AuthAccessTokenResult> {
    return this.runtime.runPromise(
      bootstrapRemoteBearerSession({
        httpBaseUrl,
        credential,
        clientMetadata: { label: "Context Agents", deviceType: "desktop", surface: "desktop" },
      }),
    );
  }

  fetchSessionState(httpBaseUrl: string, bearerToken: string): Promise<AuthSessionState> {
    return this.runtime.runPromise(fetchRemoteSessionState({ httpBaseUrl, bearerToken }));
  }

  resolvePasswordPrompt(requestId: string, password: string | null): void {
    const entry = this.pending.get(requestId);
    if (!entry) return;
    this.pending.delete(requestId);
    clearTimeout(entry.timer);
    entry.finish(password);
    this.options.onPasswordPromptSettled?.(requestId);
  }

  async dispose(): Promise<void> {
    for (const [id, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.finish(null);
      this.options.onPasswordPromptSettled?.(id);
    }
    this.pending.clear();
    try {
      await this.runtime.runPromise(
        SshTunnel.SshEnvironmentManager.pipe(Effect.flatMap((manager) => manager.closeAllTunnels)),
      );
    } finally {
      await this.runtime.dispose();
    }
  }

  private requestPassword(request: SshAuth.SshPasswordRequest): Effect.Effect<string | null, SshPasswordPromptError> {
    if (!this.options.onPasswordPrompt) {
      return Effect.fail(
        new SshPasswordPromptError({ message: `SSH password authentication required for ${request.destination}.` }),
      );
    }
    return Effect.callback<string | null, SshPasswordPromptError>((resume) => {
      const requestId = randomUUID();
      const finish = (password: string | null) => {
        if (password === null) {
          resume(
            Effect.fail(
              new SshPasswordPromptError({ message: `SSH authentication cancelled for ${request.destination}.` }),
            ),
          );
        } else {
          resume(Effect.succeed(password));
        }
      };
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        this.options.onPasswordPromptSettled?.(requestId);
        resume(
          Effect.fail(
            new SshPasswordPromptError({ message: `SSH authentication timed out for ${request.destination}.` }),
          ),
        );
      }, PROMPT_TIMEOUT_MS);
      this.pending.set(requestId, { finish, timer });
      this.options.onPasswordPrompt?.({
        requestId,
        destination: request.destination,
        username: request.username,
        prompt: request.prompt,
        expiresAt: new Date(Date.now() + PROMPT_TIMEOUT_MS).toISOString(),
      });
    });
  }
}
