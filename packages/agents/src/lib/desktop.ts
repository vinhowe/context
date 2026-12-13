import type { DesktopBridge } from "@t3tools/contracts";

type DesktopConnectionWakeupReason = "application-active" | "application-active-long" | "network-changed";

export interface DesktopConnectionWakeupEvent {
  readonly reason: DesktopConnectionWakeupReason;
  readonly online: boolean;
}

type ContextDesktopBridge = DesktopBridge & {
  readonly onConnectionWakeup?: (listener: (event: unknown) => void) => () => void;
};

/** The T3 Code desktop app's preload bridge, present only when Lite runs inside that app. */
export const desktopBridge: ContextDesktopBridge | undefined =
  typeof window === "undefined" ? undefined : (window as { desktopBridge?: ContextDesktopBridge }).desktopBridge;

function parseWakeupEvent(raw: unknown): DesktopConnectionWakeupEvent | null {
  if (typeof raw !== "object" || raw === null) return null;
  const record = raw as { readonly reason?: unknown; readonly online?: unknown };
  if (
    record.reason !== "application-active" &&
    record.reason !== "application-active-long" &&
    record.reason !== "network-changed"
  ) {
    return null;
  }
  if (typeof record.online !== "boolean") return null;
  return { reason: record.reason, online: record.online };
}

/** Subscribe to main-process OS sleep/wake and network-interface change events when available. */
export function onDesktopConnectionWakeup(listener: (event: DesktopConnectionWakeupEvent) => void): () => void {
  const subscribe = desktopBridge?.onConnectionWakeup;
  if (typeof subscribe !== "function") return () => undefined;
  return subscribe((raw) => {
    const parsed = parseWakeupEvent(raw);
    if (parsed) listener(parsed);
  });
}
