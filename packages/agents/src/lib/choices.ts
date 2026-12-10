/**
 * The new-thread form's remembered choices, in this browser's storage: each machine its own, and
 * the machine last used. Storage can be unavailable; then nothing is remembered.
 */
import { readStorage, readStorageJson, writeStorage, writeStorageJson } from "@context/ui/storage";
import type { ProviderOptionSelection } from "@t3tools/contracts";
import type { EnvironmentId } from "./t3";

export interface Choice {
  readonly projectId: string;
  readonly instanceId: string;
  readonly model: string;
  readonly runtimeMode: string;
  readonly interactionMode?: string;
  readonly modelOptions?: readonly ProviderOptionSelection[];
  readonly workspaceMode?: string;
  readonly baseRef?: string;
}

const STORAGE_KEY = "t3-lite:new-thread";
const MACHINE_KEY = "t3-lite:new-thread-machine";
const FIELDS = [
  "projectId",
  "instanceId",
  "model",
  "runtimeMode",
  "interactionMode",
  "workspaceMode",
  "baseRef",
] as const;

function parseOptionSelections(raw: unknown): readonly ProviderOptionSelection[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: ProviderOptionSelection[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const id: unknown = Reflect.get(item, "id");
    const value: unknown = Reflect.get(item, "value");
    if (typeof id === "string" && (typeof value === "string" || typeof value === "boolean")) {
      out.push({ id, value });
    }
  }
  return out.length > 0 ? out : undefined;
}

/** The stored choice's validated fields; anything else stored there is ignored. */
function parse(value: unknown): Partial<Choice> {
  if (typeof value !== "object" || value === null) return {};
  const stored = new Map(Object.entries(value));
  const strings = Object.fromEntries(
    FIELDS.flatMap((field) => {
      const entry: unknown = stored.get(field);
      return typeof entry === "string" ? [[field, entry]] : [];
    }),
  ) as Partial<Choice>;
  const modelOptions = parseOptionSelections(stored.get("modelOptions"));
  return modelOptions ? { ...strings, modelOptions } : strings;
}

/** This app's own machine keeps the original key, so choices from before machines carry over. */
const choiceKey = (id: EnvironmentId, localId: EnvironmentId) =>
  id === localId ? STORAGE_KEY : `${STORAGE_KEY}:${id}`;

export const loadChoice = (id: EnvironmentId, localId: EnvironmentId): Partial<Choice> =>
  parse(readStorageJson(choiceKey(id, localId)));

export const saveChoice = (id: EnvironmentId, localId: EnvironmentId, choice: Choice) => {
  writeStorageJson(choiceKey(id, localId), choice);
};

/** Access is one setting across machines, read from this app's own machine's choices. */
export const loadRuntimeMode = (): string | undefined => parse(readStorageJson(STORAGE_KEY)).runtimeMode;

export const loadMachine = (): string | null => readStorage(MACHINE_KEY);

export const saveMachine = (id: string) => {
  writeStorage(MACHINE_KEY, id);
};
