/**
 * Electron main-process backend for `@context/agents`: runs the pinned local `t3` server on loopback
 * and exposes T3's `@t3tools/ssh` tunnel/discovery/auth gateway for remote peers (such as `neutron`).
 */
import type {
  AuthAccessTokenResult,
  AuthSessionState,
  DesktopDiscoveredSshHost,
  DesktopEnvironmentBootstrap,
  DesktopSshEnvironmentBootstrap,
  DesktopSshEnvironmentTarget,
  DesktopSshPasswordPromptRequest,
  ExecutionEnvironmentDescriptor,
} from "@t3tools/contracts";

import { LocalT3Server, resolveT3VersionFromLauncher } from "./localServer";
import { AgentsSshService } from "./sshService";

export interface AgentsDesktopBackendOptions {
  readonly t3LauncherPath: string;
  readonly t3Version?: string | undefined;
  readonly t3Home: string;
  readonly runtimeHome?: string | undefined;
  readonly launcherIdPath: string;
  readonly log?: ((line: string) => void) | undefined;
  readonly onPasswordPrompt?: ((request: DesktopSshPasswordPromptRequest) => void) | undefined;
  readonly onPasswordPromptSettled?: ((requestId: string) => void) | undefined;
}

export interface AgentsDesktopBackend {
  start(): Promise<void>;
  stop(): Promise<void>;
  getLocalEnvironmentBootstraps(): readonly DesktopEnvironmentBootstrap[];
  getLocalEnvironmentBearerToken(): Promise<string>;
  discoverSshHosts(): Promise<readonly DesktopDiscoveredSshHost[]>;
  resolveSshHost(alias: string): Promise<DesktopSshEnvironmentTarget>;
  ensureSshEnvironment(
    target: DesktopSshEnvironmentTarget,
    options?: { readonly issuePairingToken?: boolean },
  ): Promise<DesktopSshEnvironmentBootstrap>;
  disconnectSshEnvironment(target: DesktopSshEnvironmentTarget): Promise<void>;
  fetchSshEnvironmentDescriptor(httpBaseUrl: string): Promise<ExecutionEnvironmentDescriptor>;
  bootstrapSshBearerSession(httpBaseUrl: string, credential: string): Promise<AuthAccessTokenResult>;
  fetchSshSessionState(httpBaseUrl: string, bearerToken: string): Promise<AuthSessionState>;
  resolveSshPasswordPrompt(requestId: string, password: string | null): void;
}

export function createAgentsDesktopBackend(options: AgentsDesktopBackendOptions): AgentsDesktopBackend {
  const t3Version = options.t3Version ?? resolveT3VersionFromLauncher(options.t3LauncherPath);
  const local = new LocalT3Server({
    t3LauncherPath: options.t3LauncherPath,
    t3Version,
    t3Home: options.t3Home,
    runtimeHome: options.runtimeHome,
    log: options.log,
  });
  const ssh = new AgentsSshService({
    t3Version,
    launcherIdPath: options.launcherIdPath,
    onPasswordPrompt: options.onPasswordPrompt,
    onPasswordPromptSettled: options.onPasswordPromptSettled,
  });

  return {
    start: () => local.start(),
    stop: async () => {
      await Promise.allSettled([local.stop(), ssh.dispose()]);
    },
    getLocalEnvironmentBootstraps: () => local.getBootstraps(),
    getLocalEnvironmentBearerToken: () => local.getBearerToken(),
    discoverSshHosts: () => ssh.discoverHosts(),
    resolveSshHost: (alias) => ssh.resolveHost(alias),
    ensureSshEnvironment: (target, ensureOptions) => ssh.ensureEnvironment(target, ensureOptions),
    disconnectSshEnvironment: (target) => ssh.disconnectEnvironment(target),
    fetchSshEnvironmentDescriptor: (httpBaseUrl) => ssh.fetchDescriptor(httpBaseUrl),
    bootstrapSshBearerSession: (httpBaseUrl, credential) => ssh.bootstrapBearerSession(httpBaseUrl, credential),
    fetchSshSessionState: (httpBaseUrl, bearerToken) => ssh.fetchSessionState(httpBaseUrl, bearerToken),
    resolveSshPasswordPrompt: (requestId, password) => ssh.resolvePasswordPrompt(requestId, password),
  };
}
