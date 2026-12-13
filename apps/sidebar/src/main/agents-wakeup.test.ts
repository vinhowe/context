import type { NetworkInterfaceInfo } from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";
import { snapshotNetworkInterfaces, startAgentsWakeupMonitor, type AgentsConnectionWakeupEvent } from "./agents-wakeup";

function makeIface(overrides: Partial<NetworkInterfaceInfo>): NetworkInterfaceInfo {
  return {
    address: "10.0.1.50",
    netmask: "255.255.255.0",
    family: "IPv4",
    mac: "00:11:22:33:44:55",
    internal: false,
    cidr: "10.0.1.50/24",
    ...overrides,
  } as NetworkInterfaceInfo;
}

describe("agents-wakeup", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("ignores loopback and link-local IPv6 addresses when determining online status", () => {
    const snap = snapshotNetworkInterfaces({
      lo0: [makeIface({ address: "127.0.0.1", internal: true })],
      en0: [makeIface({ address: "fe80::1", family: "IPv6", internal: false })],
    });
    expect(snap.online).toBe(false);
    expect(snap.fingerprint).toBe("");

    const onlineSnap = snapshotNetworkInterfaces({
      lo0: [makeIface({ address: "127.0.0.1", internal: true })],
      en0: [makeIface({ address: "10.0.1.50", family: "IPv4", internal: false })],
    });
    expect(onlineSnap.online).toBe(true);
    expect(onlineSnap.fingerprint).toBe("en0:IPv4:10.0.1.50");
  });

  it("emits network-changed on Wi-Fi drop/rejoin and application-active-long on resume with post-wake recheck", () => {
    vi.useFakeTimers();
    let currentIfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = {
      en0: [makeIface({ address: "10.0.1.50" })],
    };
    const listeners = new Map<string, Set<() => void>>();
    const power = {
      on: (ev: "resume" | "unlock-screen", fn: () => void) => {
        const set = listeners.get(ev) ?? new Set();
        set.add(fn);
        listeners.set(ev, set);
      },
      removeListener: (ev: "resume" | "unlock-screen", fn: () => void) => {
        listeners.get(ev)?.delete(fn);
      },
    };
    const events: AgentsConnectionWakeupEvent[] = [];
    const stop = startAgentsWakeupMonitor({
      onWakeup: (e) => events.push(e),
      readInterfaces: () => currentIfaces,
      pollIntervalMs: 10_000,
      postResumeRecheckMs: 2_500,
      power,
    });

    // No-op poll when interfaces stay unchanged.
    vi.advanceTimersByTime(10_000);
    expect(events).toEqual([]);

    // Wi-Fi drops -> offline network-changed.
    currentIfaces = { lo0: [makeIface({ address: "127.0.0.1", internal: true })] };
    vi.advanceTimersByTime(10_000);
    expect(events).toEqual([{ reason: "network-changed", online: false }]);

    // Laptop resumes while Wi-Fi is still associating, then associates 1s later.
    for (const fn of listeners.get("resume") ?? []) fn();
    expect(events.at(-1)).toEqual({ reason: "application-active-long", online: false });

    currentIfaces = { en0: [makeIface({ address: "10.0.1.51" })] };
    vi.advanceTimersByTime(2_500);
    expect(events.at(-1)).toEqual({ reason: "network-changed", online: true });

    // Screen unlock with unchanged network emits application-active.
    for (const fn of listeners.get("unlock-screen") ?? []) fn();
    expect(events.at(-1)).toEqual({ reason: "application-active", online: true });

    stop();
  });
});
