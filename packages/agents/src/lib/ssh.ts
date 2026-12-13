/**
 * SSH machines, through the desktop app. The desktop's main process does the work: it reads
 * `~/.ssh/config`, starts or reuses a T3 server on the host (installing it if needed) and forwards
 * a local port to it. This is the full app's glue between that and client-runtime's connection
 * layer (`apps/web/src/connection/platform.ts`), which pairs, saves and reconnects.
 */
import { fuzzyFilter, type FuzzyMatch } from "@context/ui/keys";
import { ConnectionBlockedError, ConnectionTransientError, sshTargetKey } from "@t3tools/client-runtime/connection";
import type { ClientCapabilities } from "@t3tools/client-runtime/platform";
import {
  AuthStandardClientScopes,
  type DesktopBridge,
  type DesktopDiscoveredSshHost,
  type DesktopSshEnvironmentBootstrap,
  type DesktopSshEnvironmentTarget,
  type EnvironmentId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { nav } from "../keys/nav.svelte";
import type { PickerItem } from "../keys/picker";
import { copy } from "./copy";
import { desktopBridge } from "./desktop";

const SSH_AUTH_CANCEL_RE = /\bssh authentication cancelled\b|\bcancelled by user\b/i;

function preparationError(cause: unknown) {
  const message = cause instanceof Error ? cause.message : String(cause);
  if (SSH_AUTH_CANCEL_RE.test(message)) {
    return new ConnectionBlockedError({ reason: "authentication", detail: message });
  }
  return new ConnectionTransientError({
    reason: "remote-unavailable",
    detail: `Could not prepare the SSH machine: ${message}`,
  });
}

const differentMachine = (label: string) =>
  new ConnectionBlockedError({
    reason: "configuration",
    detail: `That host reaches ${label}, a different machine. Add it as its own machine instead.`,
  });

// IPC keeps running after its waiter is interrupted, so a retry adopts that unfinished setup.
const pendingSetups = new Map<
  string,
  { readonly promise: Promise<DesktopSshEnvironmentBootstrap>; signal: AbortSignal }
>();

const ensure = (bridge: DesktopBridge, target: DesktopSshEnvironmentTarget) =>
  Effect.tryPromise({
    try: (signal) => {
      const key = sshTargetKey(target);
      const pending = pendingSetups.get(key);
      if (pending?.signal.aborted) {
        pending.signal = signal;
        return pending.promise;
      }
      const setup = {
        promise: bridge.ensureSshEnvironment(target, { issuePairingToken: true }),
        signal,
      };
      pendingSetups.set(key, setup);
      const forget = () => {
        if (pendingSetups.get(key) === setup) pendingSetups.delete(key);
      };
      setup.promise.then(forget, forget);
      return setup.promise;
    },
    catch: preparationError,
  });

const provision = Effect.fn("agents.ssh.provision")(function* (
  bridge: DesktopBridge,
  target: DesktopSshEnvironmentTarget,
  expectedEnvironmentId?: EnvironmentId,
) {
  const bootstrap = yield* ensure(bridge, target);
  const pairingToken = bootstrap.pairingToken;
  if (pairingToken === null) {
    return yield* new ConnectionBlockedError({
      reason: "authentication",
      detail: "The SSH machine did not issue a pairing credential.",
    });
  }
  const descriptor = yield* Effect.tryPromise({
    try: () => bridge.fetchSshEnvironmentDescriptor(bootstrap.httpBaseUrl),
    catch: preparationError,
  });
  if (expectedEnvironmentId !== undefined && descriptor.environmentId !== expectedEnvironmentId) {
    return yield* differentMachine(descriptor.label);
  }
  const access = yield* Effect.tryPromise({
    try: () => bridge.bootstrapSshBearerSession(bootstrap.httpBaseUrl, pairingToken),
    catch: preparationError,
  });
  return {
    environmentId: descriptor.environmentId,
    label: descriptor.label,
    bootstrap,
    bearerToken: access.access_token,
  };
});

/** Reuses a saved token while the host still grants the standard scopes, else pairs again. */
const prepare = Effect.fn("agents.ssh.prepare")(function* (
  bridge: DesktopBridge,
  input: {
    readonly target: DesktopSshEnvironmentTarget;
    readonly expectedEnvironmentId: EnvironmentId;
    readonly bearerToken?: string;
  },
) {
  const bearerToken = input.bearerToken;
  if (bearerToken !== undefined) {
    const bootstrap = yield* Effect.tryPromise({
      try: () => bridge.ensureSshEnvironment(input.target, { issuePairingToken: false }),
      catch: preparationError,
    });
    // Check identity before sending the saved credential.
    const descriptor = yield* Effect.tryPromise({
      try: () => bridge.fetchSshEnvironmentDescriptor(bootstrap.httpBaseUrl),
      catch: preparationError,
    });
    if (descriptor.environmentId !== input.expectedEnvironmentId) {
      return yield* differentMachine(descriptor.label);
    }
    const session = yield* Effect.tryPromise({
      try: () => bridge.fetchSshSessionState(bootstrap.httpBaseUrl, bearerToken),
      catch: preparationError,
    });
    const granted = session.permissions ?? session.scopes ?? [];
    if (session.authenticated && AuthStandardClientScopes.every((s) => granted.includes(s))) {
      return { bootstrap, bearerToken };
    }
  }
  const provisioned = yield* provision(bridge, input.target, input.expectedEnvironmentId);
  return { bootstrap: provisioned.bootstrap, bearerToken: provisioned.bearerToken };
});

const unsupported = new ConnectionBlockedError({
  reason: "unsupported",
  detail: "SSH machines need the desktop app.",
});

export const sshGateway: ClientCapabilities.SshEnvironmentGateway["Service"] = {
  provision: (target, expectedEnvironmentId) =>
    desktopBridge ? provision(desktopBridge, target, expectedEnvironmentId) : Effect.fail(unsupported),
  prepare: (input) => (desktopBridge ? prepare(desktopBridge, input) : Effect.fail(unsupported)),
  disconnect: (target) => {
    const bridge = desktopBridge;
    if (!bridge) return Effect.void;
    pendingSetups.delete(sshTargetKey(target));
    return Effect.tryPromise({
      try: () => bridge.disconnectSshEnvironment(target),
      catch: (cause) =>
        new ConnectionTransientError({
          reason: "remote-unavailable",
          detail: `Could not disconnect the SSH machine: ${String(cause)}`,
        }),
    });
  },
};

/**
 * Parses what the reader typed for a host: `alias`, `host`, `user@host`, `host:port`,
 * `user@[::1]:22`. Mirrors the full app's `parseManualDesktopSshTarget`.
 */
export function parseSshTarget(input: string): DesktopSshEnvironmentTarget | null {
  const text = input.trim();
  if (text === "" || /\s/.test(text)) return null;
  const at = text.lastIndexOf("@");
  const username = at > 0 ? text.slice(0, at) : null;
  const { hostname, port } = hostAndPort(at > 0 ? text.slice(at + 1) : text);
  if (hostname === "" || (port !== null && (port < 1 || port > 65_535))) return null;
  return { alias: hostname, hostname, username, port };
}

/** `host:port` or `[ipv6]:port` into its parts; an IPv6 address without brackets has no port. */
function hostAndPort(text: string): { hostname: string; port: number | null } {
  const [, bracketed, bracketPort] = /^\[([^\]]+)\](?::(\d+))?$/.exec(text) ?? [];
  if (bracketed !== undefined) {
    return { hostname: bracketed, port: bracketPort ? Number.parseInt(bracketPort, 10) : null };
  }
  const [, host, port] = /^([^:]*):(\d+)$/.exec(text) ?? [];
  return host === undefined || port === undefined
    ? { hostname: text, port: null }
    : { hostname: host, port: Number.parseInt(port, 10) };
}

export function formatSshTarget(target: DesktopSshEnvironmentTarget): string {
  const host = target.hostname.includes(":") ? `[${target.hostname}]` : target.hostname;
  return `${target.username ? `${target.username}@` : ""}${host}${target.port ? `:${target.port}` : ""}`;
}

/** The `~/.ssh/config` alias when it names the host, else null (for raw host/IP targets). */
export function sshTargetAlias(target: DesktopSshEnvironmentTarget): string | null {
  const alias = target.alias.trim();
  return alias !== "" && alias !== target.hostname.trim() ? alias : null;
}

// ── SSH picker host rows & password prompts ────────────────────────────────────

export const HOST_ROW = "host:";
export const TYPED_ROW = "typed:";
export const MACHINE_ROW = "machine:";

export interface KnownMachine {
  readonly id: string;
  readonly label: string;
  readonly address: string | null;
}

export function sshRows(
  query: string,
  hosts: readonly DesktopDiscoveredSshHost[],
  knownMachines: readonly KnownMachine[],
): FuzzyMatch<PickerItem>[] {
  // A host can be in both ~/.ssh/config and known_hosts; the config entry says more.
  const unique = [...hosts]
    .toSorted((a, b) => Number(a.source !== "ssh-config") - Number(b.source !== "ssh-config"))
    .filter((host, index, all) => all.findIndex((other) => other.alias === host.alias) === index);
  const rows: FuzzyMatch<PickerItem>[] = fuzzyFilter(unique, query, (host) => host.alias).map(
    ({ item: host, score, positions }) => {
      const address = formatSshTarget(host);
      const saved = knownMachines.find((machine) => machine.address === address || machine.address === host.alias);
      return {
        item: saved
          ? {
              value: `${MACHINE_ROW}${saved.id}`,
              label: host.alias,
              detail: copy("agents.ssh.connected", { label: saved.label }),
            }
          : {
              value: `${HOST_ROW}${host.alias}`,
              label: host.alias,
              detail: host.source === "ssh-config" ? address : copy("agents.ssh.known_host", { address }),
            },
        score,
        positions,
      };
    },
  );
  const typed = query.trim();
  const target = parseSshTarget(typed);
  if (target && !hosts.some((host) => host.alias === typed)) {
    rows.push({
      item: {
        value: `${TYPED_ROW}${typed}`,
        label: copy("agents.ssh.connect_to", { host: typed }),
        detail: formatSshTarget(target),
      },
      score: 0,
      positions: [],
    });
  }
  return rows;
}

export function startSshPrompts(): () => void {
  const bridge = desktopBridge;
  if (!bridge) return () => undefined;
  let open: string | null = null;
  const answer = (requestId: string, password: string | null) => {
    if (open === requestId) open = null;
    bridge.resolveSshPasswordPrompt(requestId, password).catch(() => undefined);
  };
  const stopPrompts = bridge.onSshPasswordPrompt((request) => {
    open = request.requestId;
    const who = request.username ? `${request.username}@${request.destination}` : request.destination;
    nav.openPicker({
      title: copy("agents.ssh.prompt_title", { who }),
      items: [],
      secret: true,
      source: {
        rows: () => [
          {
            item: {
              value: "send",
              label: request.prompt.trim() || copy("agents.ssh.password"),
              detail: copy("agents.ssh.enter_sends"),
            },
            score: 0,
            positions: [],
          },
        ],
        empty: () => "",
      },
      onPick: (_value, password) => answer(request.requestId, password),
      onCancel: () => answer(request.requestId, null),
    });
  });
  const stopSettled = bridge.onSshPasswordPromptSettled((requestId) => {
    if (open !== requestId) return;
    open = null;
    if (nav.picker?.secret) nav.picker = null;
  });
  return () => {
    stopPrompts();
    stopSettled();
  };
}
