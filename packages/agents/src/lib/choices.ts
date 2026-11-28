/**
 * The new-thread form's remembered choices, in this browser's storage: each machine its own, and
 * the machine last used. Storage can be unavailable; then nothing is remembered.
 */
import type { EnvironmentId } from "./t3";

export interface Choice {
  readonly projectId: string;
  readonly instanceId: string;
  readonly model: string;
  readonly runtimeMode: string;
  readonly workspaceMode?: string;
  readonly baseRef?: string;
}

const STORAGE_KEY = "t3-lite:new-thread";
const MACHINE_KEY = "t3-lite:new-thread-machine";

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Not remembered, then.
  }
}

const FIELDS = ["projectId", "instanceId", "model", "runtimeMode", "workspaceMode", "baseRef"] as const;

/** The stored choice's string fields; anything else stored there is ignored. */
function parse(raw: string | null): Partial<Choice> {
  let value: unknown;
  try {
    value = JSON.parse(raw ?? "{}");
  } catch {
    return {};
  }
  if (typeof value !== "object" || value === null) return {};
  const stored = new Map(Object.entries(value));
  return Object.fromEntries(
    FIELDS.flatMap((field) => {
      const entry: unknown = stored.get(field);
      return typeof entry === "string" ? [[field, entry]] : [];
    }),
  );
}

/** This app's own machine keeps the original key, so choices from before machines carry over. */
const choiceKey = (id: EnvironmentId, localId: EnvironmentId) =>
  id === localId ? STORAGE_KEY : `${STORAGE_KEY}:${id}`;

export const loadChoice = (id: EnvironmentId, localId: EnvironmentId): Partial<Choice> =>
  parse(read(choiceKey(id, localId)));

export const saveChoice = (id: EnvironmentId, localId: EnvironmentId, choice: Choice) =>
  write(choiceKey(id, localId), JSON.stringify(choice));

/** Access is one setting across machines, read from this app's own machine's choices. */
export const loadRuntimeMode = (): string | undefined => parse(read(STORAGE_KEY)).runtimeMode;

export const loadMachine = (): string | null => read(MACHINE_KEY);

export const saveMachine = (id: string) => write(MACHINE_KEY, id);
