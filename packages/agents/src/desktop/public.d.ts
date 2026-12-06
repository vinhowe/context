export interface AgentsPasswordPromptRequest {
  readonly requestId: string;
  readonly destination: string;
  readonly username: string | null;
  readonly prompt: string;
  readonly expiresAt: string;
}

export interface AgentsDesktopBackendOptions {
  readonly t3LauncherPath: string;
  readonly t3Version?: string | undefined;
  readonly t3Home: string;
  readonly runtimeHome?: string | undefined;
  readonly launcherIdPath: string;
  readonly log?: ((line: string) => void) | undefined;
  readonly onPasswordPrompt?: ((request: AgentsPasswordPromptRequest) => void) | undefined;
  readonly onPasswordPromptSettled?: ((requestId: string) => void) | undefined;
}

export interface AgentsDesktopBackend {
  start(): Promise<void>;
  stop(): Promise<void>;
  getLocalEnvironmentBootstraps(): readonly unknown[];
  getLocalEnvironmentBearerToken(): Promise<string>;
  discoverSshHosts(): Promise<readonly unknown[]>;
  resolveSshHost(alias: string): Promise<unknown>;
  ensureSshEnvironment(target: unknown, options?: { readonly issuePairingToken?: boolean }): Promise<unknown>;
  disconnectSshEnvironment(target: unknown): Promise<void>;
  fetchSshEnvironmentDescriptor(httpBaseUrl: string): Promise<unknown>;
  bootstrapSshBearerSession(httpBaseUrl: string, credential: string): Promise<unknown>;
  fetchSshSessionState(httpBaseUrl: string, bearerToken: string): Promise<unknown>;
  resolveSshPasswordPrompt(requestId: string, password: string | null): void;
}

export function createAgentsDesktopBackend(options: AgentsDesktopBackendOptions): AgentsDesktopBackend;
