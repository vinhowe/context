// Which of the watched sites are gated (the user: gated means covered, the off-ramp and the
// pre-flights, and the side panel needed too; all of it or none). Set on the settings page
// (settings.ts) and kept in chrome.storage.local as the apps that aren't, so a site is gated
// unless it's been let through.

const KEY = "ungated";

const appsOf = (v: unknown): string[] => (Array.isArray(v) ? v.filter((a): a is string => typeof a === "string") : []);

/** The apps let through (not gated). */
export async function ungated(): Promise<string[]> {
  return appsOf((await chrome.storage.local.get(KEY))[KEY]);
}

/** An app gated, or let through. */
export async function setGated(app: string, on: boolean): Promise<void> {
  const rest = (await ungated()).filter((a) => a !== app);
  await chrome.storage.local.set({ [KEY]: on ? rest : [...rest, app] });
}

/** Whether this page's app is gated, kept up to date as the settings change. */
export class Gating {
  private known = false;
  private through: string[] = [];

  constructor(
    private readonly app: string,
    signal: AbortSignal,
  ) {
    const changed = (changes: Record<string, chrome.storage.StorageChange>, area: string): void => {
      if (area === "local" && KEY in changes) this.through = appsOf(changes[KEY].newValue);
    };
    chrome.storage.onChanged.addListener(changed);
    signal.addEventListener("abort", () => {
      chrome.storage.onChanged.removeListener(changed);
    });
    void ungated().then((apps) => {
      this.through = apps;
      this.known = true;
    });
  }

  /** Read from storage (until then it counts as gated). */
  get ready(): boolean {
    return this.known;
  }

  get gated(): boolean {
    return !this.through.includes(this.app);
  }
}
