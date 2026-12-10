/**
 * RPC commands and reactive subscriptions for provider setup (enable/disable, managed runtime
 * installation, authentication flows, config edits, and provider refreshes). Works for any
 * connected environment (local or remote SSH).
 */
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  ProviderAuthResponse,
  ProviderAuthState,
  ProviderInstallState,
  ProviderInstanceConfig,
  ProviderInstanceId,
  ServerProvider,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";

import { read, registry } from "./atoms.svelte";
import { settle } from "./commands";
import { buildProviderInstanceUpsert, setupErrorText } from "./providerSetup";
import { server, serverConfig } from "./t3";

export interface ProviderSubscriptionState<T> {
  readonly data: T | null;
  readonly error: string | null;
}

/** Every provider reported by `id` (including disabled, uninstalled, or unauthenticated ones). */
export function allProviders(id: EnvironmentId): readonly ServerProvider[] {
  return read(server.providersValueAtom(id)) ?? [];
}

/** Existing persisted `ProviderInstanceConfig` for `instanceId` on `id`, if configured. */
export function providerInstanceConfig(
  id: EnvironmentId,
  instanceId: ProviderInstanceId,
): ProviderInstanceConfig | undefined {
  return serverConfig(id)?.settings.providerInstances[instanceId];
}

/** Live managed runtime installation stream for `instanceId` on `id`. */
export function providerInstallState(
  id: EnvironmentId,
  instanceId: ProviderInstanceId,
): ProviderSubscriptionState<ProviderInstallState> {
  const result = read(server.providerInstallState({ environmentId: id, input: { instanceId } }));
  if (AsyncResult.isSuccess(result)) return { data: result.value, error: null };
  if (AsyncResult.isFailure(result)) return { data: null, error: setupErrorText(result.cause) };
  return { data: null, error: null };
}

/** Live provider authentication stream for `instanceId` on `id`. */
export function providerAuthState(
  id: EnvironmentId,
  instanceId: ProviderInstanceId,
): ProviderSubscriptionState<ProviderAuthState> {
  const result = read(server.providerAuthState({ environmentId: id, input: { instanceId } }));
  if (AsyncResult.isSuccess(result)) return { data: result.value, error: null };
  if (AsyncResult.isFailure(result)) return { data: null, error: setupErrorText(result.cause) };
  return { data: null, error: null };
}

/** Refreshes live install/auth/model status on `id` (all providers or one instance). */
export function refreshProviders(id: EnvironmentId, instanceId?: ProviderInstanceId) {
  return settle(
    runAtomCommand(registry, server.refreshProviders, {
      environmentId: id,
      input: { ...(instanceId ? { instanceId } : {}), fresh: true, refreshModels: true },
    }),
  );
}

/** Enables or disables a provider instance on `id`. */
export function setProviderEnabled(id: EnvironmentId, provider: ServerProvider, enabled: boolean) {
  const existing = providerInstanceConfig(id, provider.instanceId);
  const instance = buildProviderInstanceUpsert(provider, existing, { enabled });
  return settle(
    runAtomCommand(registry, server.mutateProviderInstance, {
      environmentId: id,
      input: {
        patch: {},
        providerInstanceMutation: { operation: "upsert", instanceId: provider.instanceId, instance },
      },
    }),
  );
}

/** Updates provider-specific config fields (such as `binaryPath` or Antigravity `authMethod`) on `id`. */
export function updateProviderConfig(
  id: EnvironmentId,
  provider: ServerProvider,
  configPatch: Record<string, unknown>,
) {
  const existing = providerInstanceConfig(id, provider.instanceId);
  const instance = buildProviderInstanceUpsert(provider, existing, { config: configPatch });
  return settle(
    runAtomCommand(registry, server.mutateProviderInstance, {
      environmentId: id,
      input: {
        patch: {},
        providerInstanceMutation: { operation: "upsert", instanceId: provider.instanceId, instance },
      },
    }),
  );
}

export function startProviderInstall(id: EnvironmentId, instanceId: ProviderInstanceId) {
  return settle(runAtomCommand(registry, server.startProviderInstall, { environmentId: id, input: { instanceId } }));
}

export function cancelProviderInstall(id: EnvironmentId, instanceId: ProviderInstanceId, operationId: string) {
  return settle(
    runAtomCommand(registry, server.cancelProviderInstall, {
      environmentId: id,
      input: { instanceId, operationId },
    }),
  );
}

export function removeProviderInstallation(id: EnvironmentId, instanceId: ProviderInstanceId) {
  return settle(
    runAtomCommand(registry, server.removeProviderInstallation, { environmentId: id, input: { instanceId } }),
  );
}

export function startProviderAuth(id: EnvironmentId, instanceId: ProviderInstanceId, methodId?: string) {
  return settle(
    runAtomCommand(registry, server.startProviderAuth, {
      environmentId: id,
      input: { instanceId, ...(methodId ? { methodId } : {}) },
    }),
  );
}

export function respondProviderAuth(
  id: EnvironmentId,
  input: {
    readonly instanceId: ProviderInstanceId;
    readonly flowId: string;
    readonly interactionId: string;
    readonly response: ProviderAuthResponse;
  },
) {
  return settle(runAtomCommand(registry, server.respondProviderAuth, { environmentId: id, input }));
}

export function completeProviderAuth(
  id: EnvironmentId,
  input: { readonly instanceId: ProviderInstanceId; readonly flowId: string; readonly callbackUrl: string },
) {
  return settle(runAtomCommand(registry, server.completeProviderAuth, { environmentId: id, input }));
}

export function cancelProviderAuth(id: EnvironmentId, instanceId: ProviderInstanceId, flowId: string) {
  return settle(
    runAtomCommand(registry, server.cancelProviderAuth, {
      environmentId: id,
      input: { instanceId, flowId },
    }),
  );
}

export function logoutProviderAuth(id: EnvironmentId, instanceId: ProviderInstanceId) {
  return settle(runAtomCommand(registry, server.logoutProviderAuth, { environmentId: id, input: { instanceId } }));
}
