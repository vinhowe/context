/**
 * The machines Lite talks to: this app's own T3 server, and saved ones reached over SSH or a URL.
 * Like t3.ts, the boundary with client-runtime: its connection catalog and onboarding.
 */
import { ConnectionOnboarding, type ConnectionCatalogEntry } from "@t3tools/client-runtime/connection";
import { createEnvironmentCatalogAtoms, enabledEnvironmentIds } from "@t3tools/client-runtime/state/connections";
import { createRuntimeCommand, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { DesktopSshEnvironmentTarget, EnvironmentId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";

import { read, registry } from "./atoms.svelte";
import { desktopBridge, onDesktopConnectionWakeup } from "./desktop";
import { runtime } from "./runtime";
import { formatSshTarget, sshTargetAlias } from "./ssh";
import { settle } from "./t3";

const catalog = createEnvironmentCatalogAtoms(runtime);

const connectSshCommand = createRuntimeCommand(runtime, {
  label: "lite:connect-ssh",
  concurrency: {
    mode: "serial",
    key: (input: ConnectionOnboarding.SshConnectionInput) => JSON.stringify(input.target),
  },
  execute: (input: ConnectionOnboarding.SshConnectionInput) =>
    ConnectionOnboarding.ConnectionOnboarding.pipe(Effect.flatMap((onboarding) => onboarding.registerSsh(input))),
});

/** A T3 server Lite talks to: this app's own, or one reached over SSH or a saved URL. */
export interface Machine {
  readonly id: EnvironmentId;
  readonly label: string;
  readonly kind: "local" | "ssh" | "remote";
  /** `user@host:port` for SSH, the URL's host for a saved remote. */
  readonly address: string | null;
}

function sshMachineOf(
  id: EnvironmentId,
  fallbackLabel: string,
  profile: ConnectionCatalogEntry["profile"] extends Option.Option<infer P> ? P | undefined : never,
): Machine {
  const sshTarget = profile?._tag === "SshConnectionProfile" ? profile.target : null;
  const label = (sshTarget ? sshTargetAlias(sshTarget) : null) ?? fallbackLabel;
  return { id, label, kind: "ssh", address: sshTarget ? formatSshTarget(sshTarget) : null };
}

/** A catalog entry as a machine; a T3 Connect (relay) entry isn't one Lite can reach. */
function machineOf(id: EnvironmentId, entry: ConnectionCatalogEntry): Machine | null {
  const { target } = entry;
  const profile = Option.getOrUndefined(entry.profile);
  if (target._tag === "PrimaryConnectionTarget") return { id, label: target.label, kind: "local", address: null };
  if (target._tag === "SshConnectionTarget") return sshMachineOf(id, target.label, profile);
  if (target._tag === "BearerConnectionTarget") {
    const address = profile?._tag === "BearerConnectionProfile" ? new URL(profile.httpBaseUrl).host : null;
    return { id, label: target.label, kind: "remote", address };
  }
  return null;
}

/** Every machine, this app's own first, then saved ones in the order they were added. Reactive. */
export function machines(): Machine[] {
  const state = read(catalog.catalogValueAtom);
  const enabled = new Set(enabledEnvironmentIds(state));
  const list = [...state.entries]
    .filter(([id]) => enabled.has(id))
    .flatMap(([id, entry]) => machineOf(id, entry) ?? []);
  return [...list.filter((machine) => machine.kind === "local"), ...list.filter((machine) => machine.kind !== "local")];
}

/** This app's own server, once it has registered. */
export function environmentId(): EnvironmentId | null {
  return machines().find((machine) => machine.kind === "local")?.id ?? null;
}

/**
 * Connects a machine over SSH and saves it: the desktop app starts (or installs) a T3 server
 * there and tunnels to it. Resolves with the machine once it is registered.
 */
export function connectSsh(target: DesktopSshEnvironmentTarget): Promise<EnvironmentId> {
  return settle(runAtomCommand(registry, connectSshCommand, { target, label: sshTargetAlias(target) ?? "" }));
}

export function connectionPhase(id: EnvironmentId): string {
  const state = read(catalog.stateAtom(id));
  return AsyncResult.isSuccess(state) ? state.value.phase : "starting";
}

const RETRYABLE_PHASES = new Set(["backoff", "offline", "blocked"]);
const NUDGE_COOLDOWN_MS = 5_000;
const lastNudgeByEnv = new Map<EnvironmentId, number>();

export function connectionRetryable(phase: string): boolean {
  return RETRYABLE_PHASES.has(phase);
}

/** Immediately reset backoff and retry connecting an environment (ignoring stale offline reports). */
export function retryEnvironment(id: EnvironmentId): Promise<void> {
  lastNudgeByEnv.set(id, Date.now());
  return settle(runAtomCommand(registry, catalog.retryNow, id));
}

/** Gently wake a backed-off or offline environment on user interaction, rate-limited per machine. */
export function nudgeEnvironmentIfDisconnected(id: EnvironmentId): void {
  const state = registry.get(catalog.stateAtom(id));
  const phase = AsyncResult.isSuccess(state) ? state.value.phase : null;
  if (!phase || !RETRYABLE_PHASES.has(phase)) return;
  const now = Date.now();
  const prev = lastNudgeByEnv.get(id) ?? 0;
  if (now - prev < NUDGE_COOLDOWN_MS) return;
  lastNudgeByEnv.set(id, now);
  void runAtomCommand(registry, catalog.retryNow, id).catch(() => undefined);
}

/** Connection phase of this app's own local server, or `"registering"` before it registers. */
export function localConnectionPhase(): string {
  const id = environmentId();
  return id === null ? "registering" : connectionPhase(id);
}

const DISMISSED_SSH_KEY = "context.agents.dismissedSshPeers";
const LEGACY_SEEDED_SSH_KEY = "context.agents.seededSshPeers";
const attemptedSshPeers = new Set<string>();
const failedSshPeers = new Set<string>();
let sshSeedRetryInstalled = false;

function ensureSshSeedRecoveryListener(): void {
  if (sshSeedRetryInstalled || typeof window === "undefined") return;
  sshSeedRetryInstalled = true;
  const clearFailed = () => {
    for (const alias of failedSshPeers) attemptedSshPeers.delete(alias);
    failedSshPeers.clear();
  };
  window.addEventListener("online", clearFailed);
  onDesktopConnectionWakeup((event) => {
    if (event.online) clearFailed();
  });
}

function readDismissedSshPeers(): Set<string> {
  if (typeof localStorage === "undefined") return new Set();
  try {
    // Drop legacy "seeded once" key that permanently blocked re-seeding after catalog loss.
    localStorage.removeItem(LEGACY_SEEDED_SSH_KEY);
    const raw = localStorage.getItem(DISMISSED_SSH_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}

/** Connect each missing default SSH peer when running under `desktopBridge`; retries failed seeds after network recovery. */
export function seedDefaultSshPeers(aliases: readonly string[], known: readonly Machine[]): void {
  const bridge = desktopBridge;
  if (!bridge || aliases.length === 0) return;
  ensureSshSeedRecoveryListener();
  const dismissed = readDismissedSshPeers();
  for (const raw of aliases) {
    const alias = raw.trim();
    const lower = alias.toLowerCase();
    const isKnown = known.some(
      (m) =>
        m.kind === "ssh" && (m.label.toLowerCase() === lower || (m.address?.toLowerCase().includes(lower) ?? false)),
    );
    if (!alias || dismissed.has(alias) || attemptedSshPeers.has(alias) || isKnown) continue;
    attemptedSshPeers.add(alias);
    failedSshPeers.delete(alias);
    void bridge
      .resolveSshHost(alias)
      .then((target) => connectSsh(target))
      .catch(() => {
        // Defer re-attempt until network recovers so reactive updates do not hammer an offline host.
        failedSshPeers.add(alias);
      });
  }
}
