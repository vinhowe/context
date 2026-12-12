/**
 * RPC commands and reactive subscriptions for provider setup (enable/disable, managed runtime
 * installation, authentication flows, config edits, and provider refreshes). Works for any
 * connected environment (local or remote SSH).
 */
import type {
  EnvironmentId,
  McpServerConfig,
  McpServerName,
  ProviderAuthResponse,
  ProviderAuthState,
  ProviderInstallState,
  ProviderInstanceConfig,
  ProviderInstanceId,
  ServerProvider,
} from "@t3tools/contracts";
import type { AsyncResult, Atom } from "effect/reactivity";

import { read } from "./atoms.svelte";
import { buildProviderInstanceUpsert, setupErrorText } from "./providerSetup";
import { readQuery, runRpc, server, serverConfig } from "./t3";

export interface ProviderSubscriptionState<T> {
  readonly data: T | null;
  readonly error: string | null;
}

function readProviderSub<T, E>(atom: Atom.Atom<AsyncResult.AsyncResult<T, E>>): ProviderSubscriptionState<T> {
  return readQuery<T, E, ProviderSubscriptionState<T>>(atom, (data) => ({ data, error: null }), {
    loading: { data: null, error: null },
    failed: (cause) => ({ data: null, error: setupErrorText(cause) }),
  });
}

export function allProviders(id: EnvironmentId): readonly ServerProvider[] {
  return read(server.providersValueAtom(id)) ?? [];
}

export function providerInstanceConfig(
  id: EnvironmentId,
  instanceId: ProviderInstanceId,
): ProviderInstanceConfig | undefined {
  return serverConfig(id)?.settings.providerInstances[instanceId];
}

export function providerInstallState(
  id: EnvironmentId,
  instanceId: ProviderInstanceId,
): ProviderSubscriptionState<ProviderInstallState> {
  return readProviderSub(server.providerInstallState({ environmentId: id, input: { instanceId } }));
}

export function providerAuthState(
  id: EnvironmentId,
  instanceId: ProviderInstanceId,
): ProviderSubscriptionState<ProviderAuthState> {
  return readProviderSub(server.providerAuthState({ environmentId: id, input: { instanceId } }));
}

function upsertProviderInstance(
  id: EnvironmentId,
  provider: ServerProvider,
  patch: { readonly enabled?: boolean; readonly config?: Record<string, unknown> },
) {
  const instance = buildProviderInstanceUpsert(provider, providerInstanceConfig(id, provider.instanceId), patch);
  return runRpc(server.mutateProviderInstance, id, {
    patch: {},
    providerInstanceMutation: { operation: "upsert", instanceId: provider.instanceId, instance },
  });
}

export function refreshProviders(id: EnvironmentId, instanceId?: ProviderInstanceId) {
  return runRpc(server.refreshProviders, id, {
    ...(instanceId ? { instanceId } : {}),
    fresh: true,
    refreshModels: true,
  });
}

export function setProviderEnabled(id: EnvironmentId, provider: ServerProvider, enabled: boolean) {
  return upsertProviderInstance(id, provider, { enabled });
}

export function updateProviderConfig(
  id: EnvironmentId,
  provider: ServerProvider,
  configPatch: Record<string, unknown>,
) {
  return upsertProviderInstance(id, provider, { config: configPatch });
}

export const startProviderInstall = (id: EnvironmentId, instanceId: ProviderInstanceId) =>
  runRpc(server.startProviderInstall, id, { instanceId });

export const cancelProviderInstall = (id: EnvironmentId, instanceId: ProviderInstanceId, operationId: string) =>
  runRpc(server.cancelProviderInstall, id, { instanceId, operationId });

export const removeProviderInstallation = (id: EnvironmentId, instanceId: ProviderInstanceId) =>
  runRpc(server.removeProviderInstallation, id, { instanceId });

export const startProviderAuth = (id: EnvironmentId, instanceId: ProviderInstanceId, methodId?: string) =>
  runRpc(server.startProviderAuth, id, { instanceId, ...(methodId ? { methodId } : {}) });

export const respondProviderAuth = (
  id: EnvironmentId,
  input: {
    readonly instanceId: ProviderInstanceId;
    readonly flowId: string;
    readonly interactionId: string;
    readonly response: ProviderAuthResponse;
  },
) => runRpc(server.respondProviderAuth, id, input);

export const completeProviderAuth = (
  id: EnvironmentId,
  input: { readonly instanceId: ProviderInstanceId; readonly flowId: string; readonly callbackUrl: string },
) => runRpc(server.completeProviderAuth, id, input);

export const cancelProviderAuth = (id: EnvironmentId, instanceId: ProviderInstanceId, flowId: string) =>
  runRpc(server.cancelProviderAuth, id, { instanceId, flowId });

export const logoutProviderAuth = (id: EnvironmentId, instanceId: ProviderInstanceId) =>
  runRpc(server.logoutProviderAuth, id, { instanceId });

/** Reactive list of environment-wide MCP servers configured on `id`, sorted by name. */
export function environmentMcpServers(id: EnvironmentId): readonly (readonly [string, McpServerConfig])[] {
  const map = serverConfig(id)?.settings.mcpServers ?? {};
  return Object.entries(map).sort(([a], [b]) => a.localeCompare(b));
}

export function upsertMcpServer(id: EnvironmentId, name: McpServerName, config: McpServerConfig) {
  return runRpc(server.updateSettings, id, {
    patch: { mcpServers: { [name]: config } },
  });
}

export function removeMcpServer(id: EnvironmentId, name: McpServerName) {
  return runRpc(server.updateSettings, id, {
    patch: { mcpServers: { [name]: null } },
  });
}
