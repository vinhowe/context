// OS sleep/wake and network-interface change monitor for remote agent connections (e.g. SSH peers).
// Chromium's `navigator.onLine` and `visibilitychange` frequently miss macOS Wi-Fi drops/rejoins
// and lid-open wakes when the desktop window stays visible; watching `powerMonitor` + non-internal
// `os.networkInterfaces()` gives client-runtime's EnvironmentSupervisor reliable wakeups.
import { networkInterfaces, type NetworkInterfaceInfo } from "node:os";
import { powerMonitor } from "electron";

type AgentsConnectionWakeupReason = "application-active" | "application-active-long" | "network-changed";

export interface AgentsConnectionWakeupEvent {
  readonly reason: AgentsConnectionWakeupReason;
  readonly online: boolean;
}

export interface NetworkSnapshot {
  readonly fingerprint: string;
  readonly online: boolean;
}

const POLL_INTERVAL_MS = 10_000;
const POST_RESUME_RECHECK_MS = 2_500;

export function snapshotNetworkInterfaces(
  ifaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces(),
): NetworkSnapshot {
  const entries: string[] = [];
  for (const [name, list] of Object.entries(ifaces)) {
    if (!list) continue;
    for (const info of list) {
      if (info.internal) continue;
      // Ignore IPv6 link-local addresses (fe80::) which remain present on down/unassociated Wi-Fi links.
      if (info.family === "IPv6" && info.address.toLowerCase().startsWith("fe80:")) continue;
      entries.push(`${name}:${info.family}:${info.address}`);
    }
  }
  entries.sort();
  return {
    fingerprint: entries.join("|"),
    online: entries.length > 0,
  };
}

export interface AgentsWakeupMonitorDeps {
  readonly onWakeup: (event: AgentsConnectionWakeupEvent) => void;
  readonly readInterfaces?: () => NodeJS.Dict<NetworkInterfaceInfo[]>;
  readonly pollIntervalMs?: number;
  readonly postResumeRecheckMs?: number;
  readonly power?: {
    readonly on: (event: "resume" | "unlock-screen", listener: () => void) => void;
    readonly removeListener: (event: "resume" | "unlock-screen", listener: () => void) => void;
  };
}

export function startAgentsWakeupMonitor(deps: AgentsWakeupMonitorDeps): () => void {
  const readIfaces = deps.readInterfaces ?? networkInterfaces;
  const pollMs = deps.pollIntervalMs ?? POLL_INTERVAL_MS;
  const resumeRecheckMs = deps.postResumeRecheckMs ?? POST_RESUME_RECHECK_MS;
  const power = deps.power ?? powerMonitor;

  let last = snapshotNetworkInterfaces(readIfaces());
  let postResumeTimer: ReturnType<typeof setTimeout> | null = null;

  const checkNetworkChange = (): NetworkSnapshot & { readonly changed: boolean } => {
    const next = snapshotNetworkInterfaces(readIfaces());
    const changed = next.fingerprint !== last.fingerprint;
    last = next;
    return { ...next, changed };
  };

  const onResume = (): void => {
    const snap = checkNetworkChange();
    deps.onWakeup({ reason: "application-active-long", online: snap.online });
    if (postResumeTimer !== null) clearTimeout(postResumeTimer);
    postResumeTimer = setTimeout(() => {
      postResumeTimer = null;
      const later = checkNetworkChange();
      if (later.changed) {
        deps.onWakeup({ reason: "network-changed", online: later.online });
      }
    }, resumeRecheckMs);
    postResumeTimer.unref();
  };

  const onUnlock = (): void => {
    const snap = checkNetworkChange();
    deps.onWakeup({
      reason: snap.changed ? "network-changed" : "application-active",
      online: snap.online,
    });
  };

  const pollTimer = setInterval(() => {
    const snap = checkNetworkChange();
    if (snap.changed) {
      deps.onWakeup({ reason: "network-changed", online: snap.online });
    }
  }, pollMs);
  pollTimer.unref();

  power.on("resume", onResume);
  power.on("unlock-screen", onUnlock);

  return () => {
    clearInterval(pollTimer);
    if (postResumeTimer !== null) {
      clearTimeout(postResumeTimer);
      postResumeTimer = null;
    }
    power.removeListener("resume", onResume);
    power.removeListener("unlock-screen", onUnlock);
  };
}
