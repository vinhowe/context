/**
 * Pure state-derivation and mutation builders for provider setup (enable/disable, managed runtime
 * install, OAuth / code / callback / terminal auth, and provider config). Works identically for
 * local and remote SSH environments.
 */
import {
  ANTIGRAVITY_AUTH_METHODS,
  type AntigravityAuthMethod,
  type ProviderAuthInteraction,
  type ProviderAuthState,
  type ProviderInstallState,
  type ProviderInstanceConfig,
  type ServerProvider,
} from "@t3tools/contracts";

import { copy, type CopyRef } from "./copy";

export type ProviderStatusTone = "ready" | "warning" | "error" | "muted";

export interface ProviderStatusSummary {
  readonly tone: ProviderStatusTone;
  readonly label: CopyRef;
}

export type InstallActionKind = "cancel" | "install" | "update" | "reinstall" | "retry" | "install_managed";

export interface ProviderAuthViewState {
  readonly active: boolean;
  readonly signedIn: boolean;
  readonly usesCredentials: boolean;
  readonly needsExternalSetup: boolean;
  readonly canSignIn: boolean;
  readonly canSignOut: boolean;
  readonly url: string | null;
  readonly interaction: ProviderAuthInteraction | null;
  readonly acceptsCallback: boolean;
  readonly description: CopyRef;
}

export interface AntigravityConfigValues {
  readonly authMethod: AntigravityAuthMethod;
  readonly binaryPath: string;
  readonly gcpProject: string;
  readonly gcpLocation: string;
}

const INSTALL_ACTIVE_PHASES = new Set(["downloading", "extracting", "verifying"]);
const AUTH_ACTIVE_PHASES = new Set(["starting", "waiting", "verifying"]);
const PRIORITY_DRIVERS: Readonly<Record<string, number>> = {
  antigravity: 0,
  claudeAgent: 1,
  codex: 2,
};

const priorityFor = (provider: ServerProvider): number => PRIORITY_DRIVERS[provider.driver] ?? 10;

/** Orders providers so enabled ones and primary harnesses appear first, stable by display name. */
export function orderSetupProviders(list: readonly ServerProvider[]): ServerProvider[] {
  return [...list].toSorted((a, b) => {
    const enabledDiff = Number(b.enabled) - Number(a.enabled);
    if (enabledDiff !== 0) return enabledDiff;
    const prioDiff = priorityFor(a) - priorityFor(b);
    if (prioDiff !== 0) return prioDiff;
    return (a.displayName ?? a.instanceId).localeCompare(b.displayName ?? b.instanceId);
  });
}

/** True when a provider is currently running an install/download/verify operation. */
export const isInstallActive = (install: ProviderInstallState | null): boolean =>
  install !== null && INSTALL_ACTIVE_PHASES.has(install.phase);

/** True when a provider has an active sign-in flow in flight. */
export const isAuthActive = (auth: ProviderAuthState | null): boolean =>
  auth !== null && AUTH_ACTIVE_PHASES.has(auth.phase);

const statusEntry = (tone: ProviderStatusTone, key: string): ProviderStatusSummary => ({ tone, label: copy(key) });

/** High-level status badge for a provider card. */
export function providerStatusSummary(
  provider: ServerProvider,
  install: ProviderInstallState | null,
  auth: ProviderAuthState | null,
): ProviderStatusSummary {
  if (!provider.enabled) return statusEntry("muted", "agents.providers.status_disabled");
  if (isInstallActive(install)) return statusEntry("warning", "agents.providers.status_installing");
  if (isAuthActive(auth)) return statusEntry("warning", "agents.providers.status_signing_in");
  if (!provider.installed) return statusEntry("warning", "agents.providers.status_not_installed");
  if (provider.status === "error") return statusEntry("error", "agents.providers.status_error");
  if (provider.auth.status === "unauthenticated")
    return statusEntry("warning", "agents.providers.status_sign_in_needed");
  if (provider.status === "ready") return statusEntry("ready", "agents.providers.status_ready");
  return statusEntry("warning", "agents.providers.status_needs_setup");
}

function asConfigRecord(config: unknown): Record<string, unknown> {
  if (config === null || typeof config !== "object" || Array.isArray(config)) return {};
  return config as Record<string, unknown>;
}

const trimmedField = (obj: Record<string, unknown>, key: string): string => {
  const value = obj[key];
  return typeof value === "string" ? value.trim() : "";
};

/** Whether a custom binary path override is configured for this provider instance. */
export const readBinaryPath = (config: unknown): string => trimmedField(asConfigRecord(config), "binaryPath");

/** Extracts Antigravity-specific config fields safely from an unknown instance config blob. */
export function readAntigravityConfig(config: unknown): AntigravityConfigValues {
  const obj = asConfigRecord(config);
  const rawMethod = obj.authMethod;
  const authMethod = ANTIGRAVITY_AUTH_METHODS.find((method) => method.value === rawMethod)?.value ?? "oauth-personal";
  return {
    authMethod,
    binaryPath: trimmedField(obj, "binaryPath"),
    gcpProject: trimmedField(obj, "gcpProject"),
    gcpLocation: trimmedField(obj, "gcpLocation"),
  };
}

function downloadProgressCopy(install: ProviderInstallState): CopyRef {
  const downloaded = (install.downloadedBytes / 1_000_000).toFixed(1);
  if (install.totalBytes === null) return copy("agents.providers.install_downloading_unknown", { downloaded });
  return copy("agents.providers.install_downloading", {
    downloaded,
    total: (install.totalBytes / 1_000_000).toFixed(1),
  });
}

function isRuntimeInstalled(
  provider: ServerProvider,
  install: ProviderInstallState | null,
  usesCustomBinary: boolean,
): boolean {
  return provider.installed || (!usesCustomBinary && install?.installedVersion != null);
}

function idleInstallStatus(
  provider: ServerProvider,
  install: ProviderInstallState,
  usesCustomBinary: boolean,
): CopyRef {
  if (isRuntimeInstalled(provider, install, usesCustomBinary)) {
    const version = install.installedVersion ?? provider.version;
    return version
      ? copy("agents.providers.install_installed_version", { version })
      : copy("agents.providers.install_installed");
  }
  if (usesCustomBinary) {
    return copy(
      provider.enabled ? "agents.providers.install_custom_missing" : "agents.providers.install_custom_unchecked",
    );
  }
  if (install.totalBytes) {
    return copy("agents.providers.install_download_size", { size: Math.ceil(install.totalBytes / 1_000_000) });
  }
  return copy("agents.providers.install_not_installed");
}

/** Formats the runtime installation status line for a provider. */
export function installStatusText(
  provider: ServerProvider,
  install: ProviderInstallState | null,
  usesCustomBinary: boolean,
): CopyRef {
  if (install === null) return copy("agents.providers.install_checking");
  if (install.phase === "downloading") return downloadProgressCopy(install);
  if (install.phase === "extracting") return copy("agents.providers.install_extracting");
  if (install.phase === "verifying") return copy("agents.providers.install_verifying");
  return idleInstallStatus(provider, install, usesCustomBinary);
}

function managedInstallAction(install: ProviderInstallState): InstallActionKind {
  return install.version && install.version !== install.installedVersion ? "update" : "reinstall";
}

function idleInstallAction(
  provider: ServerProvider,
  install: ProviderInstallState | null,
  usesCustomBinary: boolean,
): InstallActionKind {
  if (install?.installedVersion) return managedInstallAction(install);
  if (install?.phase === "failed" || install?.phase === "cancelled") return "retry";
  return isRuntimeInstalled(provider, install, usesCustomBinary) ? "install_managed" : "install";
}

/** Chooses the primary install action button, or null if none applies. */
export function installActionKind(
  provider: ServerProvider,
  install: ProviderInstallState | null,
  usesCustomBinary: boolean,
): InstallActionKind | null {
  if (isInstallActive(install)) return install?.operationId ? "cancel" : null;
  if (!provider.setup?.canInstall) return null;
  return idleInstallAction(provider, install, usesCustomBinary);
}

function activeAuthDescription(
  phase: ProviderAuthState["phase"] | undefined,
  interaction: ProviderAuthInteraction | null,
  usesCredentials: boolean,
): CopyRef {
  if (phase === "starting") {
    return copy(usesCredentials ? "agents.providers.auth_connecting" : "agents.providers.auth_starting");
  }
  if (phase === "verifying") {
    return copy(usesCredentials ? "agents.providers.auth_verifying_creds" : "agents.providers.auth_verifying");
  }
  if (interaction?.type === "terminal") return copy("agents.providers.auth_wait_terminal");
  if (interaction?.type === "credentials") return copy("agents.providers.auth_wait_code");
  return copy("agents.providers.auth_wait_browser");
}

function idleAuthDescription(signedIn: boolean, needsExternalSetup: boolean, usesCredentials: boolean): CopyRef {
  if (signedIn) return copy("agents.providers.auth_signed_in");
  if (needsExternalSetup) return copy("agents.providers.auth_external_only");
  return copy(usesCredentials ? "agents.providers.auth_connect_prompt" : "agents.providers.auth_sign_in_prompt");
}

function authLinkUrl(auth: ProviderAuthState | null, interaction: ProviderAuthInteraction | null): string | null {
  if (interaction?.type === "browser" || interaction?.type === "deviceCode") return interaction.url;
  return auth?.authorizationUrl ?? null;
}

const isCredentialAuth = (provider: ServerProvider): boolean =>
  provider.driver === "antigravity" &&
  (provider.auth.type === "gemini-api-key" || provider.auth.type === "agent-platform");

const isSignedInProvider = (provider: ServerProvider, auth: ProviderAuthState | null): boolean =>
  provider.auth.status === "authenticated" || (provider.auth.status === "unknown" && auth?.phase === "succeeded");

const isExternalOnlyAuth = (provider: ServerProvider, auth: ProviderAuthState | null): boolean =>
  provider.setup?.canAuthenticate === false || (provider.driver === "acpRegistry" && auth?.methods?.length === 0);

function acceptsCallbackFor(url: string | null, interaction: ProviderAuthInteraction | null): boolean {
  if (url === null) return false;
  return interaction?.type === "browser" ? Boolean(interaction.acceptsCallback) : interaction === null;
}

function canSignOutProvider(provider: ServerProvider, active: boolean, signedIn: boolean): boolean {
  if (active || !signedIn) return false;
  return Boolean(provider.auth.canLogout ?? provider.setup?.canAuthenticate);
}

/** Derives all view flags for a provider's authentication section. */
export function deriveAuthViewState(provider: ServerProvider, auth: ProviderAuthState | null): ProviderAuthViewState {
  const active = isAuthActive(auth);
  const signedIn = isSignedInProvider(provider, auth);
  const interaction = auth?.interaction ?? null;
  const usesCredentials = isCredentialAuth(provider);
  const needsExternalSetup = !active && !signedIn && isExternalOnlyAuth(provider, auth);
  const url = authLinkUrl(auth, interaction);
  return {
    active,
    signedIn,
    usesCredentials,
    needsExternalSetup,
    canSignIn: !active && !needsExternalSetup && provider.setup?.canAuthenticate !== false,
    canSignOut: canSignOutProvider(provider, active, signedIn),
    url,
    interaction,
    acceptsCallback: acceptsCallbackFor(url, interaction),
    description: active
      ? activeAuthDescription(auth?.phase, interaction, usesCredentials)
      : idleAuthDescription(signedIn, needsExternalSetup, usesCredentials),
  };
}

/** Validates an external sign-in or documentation URL before opening it. */
export function isSafeExternalUrl(raw: string | null | undefined): raw is string {
  if (!raw) return false;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

function mergeConfigRecord(existing: unknown, patch: Record<string, unknown> | undefined): unknown {
  if (!patch) return existing;
  const next: Record<string, unknown> = { ...asConfigRecord(existing) };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) delete next[key];
    else next[key] = value;
  }
  return next;
}

/**
 * Builds the `ProviderInstanceConfig` payload for an `upsert` mutation, preserving existing fields
 * and merging any config edits.
 */
export function buildProviderInstanceUpsert(
  provider: Pick<ServerProvider, "driver" | "displayName" | "enabled">,
  existing: ProviderInstanceConfig | undefined,
  patch: { readonly enabled?: boolean; readonly config?: Record<string, unknown> },
): ProviderInstanceConfig {
  const base: ProviderInstanceConfig = existing ?? { driver: provider.driver };
  const displayName = base.displayName ?? provider.displayName;
  const config = mergeConfigRecord(base.config, patch.config);
  return {
    ...base,
    enabled: patch.enabled ?? base.enabled ?? provider.enabled,
    ...(displayName ? { displayName } : {}),
    ...(config !== undefined ? { config } : {}),
  };
}

/** Returns a safe human-readable error message from a failed RPC promise. */
export function setupErrorText(cause: unknown): string {
  if (cause instanceof Error && cause.message.trim()) return cause.message.trim();
  const text = String(cause).trim();
  return text || "Provider setup failed.";
}

export interface ProviderActionState {
  busy: boolean;
  error: string | null;
}

/** Guards an async provider RPC action with shared busy/error state. */
export async function runProviderAction(state: ProviderActionState, task: () => Promise<unknown>): Promise<boolean> {
  if (state.busy) return false;
  state.busy = true;
  state.error = null;
  try {
    await task();
    return true;
  } catch (cause: unknown) {
    state.error = setupErrorText(cause);
    return false;
  } finally {
    state.busy = false;
  }
}
