/**
 * User preference for agent desktop notifications (`current_task` by default).
 * Shared between Settings (`ProvidersView.svelte`) and the desktop notification coordinator.
 */
export type AgentNotificationScope = "current_task" | "all" | "off";

const STORAGE_KEY = "context:agents:notification-scope:v1";

function isScope(value: unknown): value is AgentNotificationScope {
  return value === "current_task" || value === "all" || value === "off";
}

function readStoredScope(): AgentNotificationScope {
  if (typeof localStorage === "undefined") return "current_task";
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return isScope(raw) ? raw : "current_task";
  } catch {
    return "current_task";
  }
}

class NotificationPrefsStore {
  scope = $state<AgentNotificationScope>(readStoredScope());

  setScope(next: AgentNotificationScope): void {
    this.scope = next;
    if (typeof localStorage === "undefined") return;
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // Ignore storage errors in restricted environments.
    }
  }
}

export const notificationPrefs = new NotificationPrefsStore();
