import type { DesktopBridge } from "@t3tools/contracts";

/** The T3 Code desktop app's preload bridge, present only when Lite runs inside that app. */
export const desktopBridge: DesktopBridge | undefined =
  typeof window === "undefined" ? undefined : (window as { desktopBridge?: DesktopBridge }).desktopBridge;
