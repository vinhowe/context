/**
 * What the new-thread form's pickers offer: machines, projects (ordered as the full app orders
 * them), providers, models and access levels. Pure: the form passes in what the server has.
 */
import type { ProviderInteractionMode, ProviderOptionDescriptor } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

import type { PickerItem } from "../keys/picker";
import { copy, type CopyRef } from "./copy";
import {
  buildModelOptionPickerItems,
  currentModelOptionPickerValue,
  INTERACTION_MODES,
  runtimeModeItems,
} from "./modelOptions";
import type { Project, ServerProvider, ShellView, VcsRef } from "./t3";
import type { Machine } from "./machines";
import { branchItems, workspaceModeItems, type WorkspaceMode } from "./worktreeForm";

export interface FormRowSpec {
  readonly id: string;
  readonly label: CopyRef;
  readonly key: string;
  readonly items: readonly PickerItem[];
  readonly value: string;
  readonly set: (value: string) => void;
}

const formRow = (spec: Omit<FormRowSpec, "label">): FormRowSpec => ({
  ...spec,
  label: copy(`agents.form.${spec.id}`),
});

export interface NewThreadRowsInput {
  readonly showMachines: boolean;
  readonly canConnectSsh: boolean;
  readonly machines: readonly Machine[];
  readonly environmentId: string;
  readonly projects: readonly Project[];
  readonly scratchRoot: string | null;
  readonly projectId: string;
  readonly isGitProject: boolean;
  readonly refs: readonly VcsRef[];
  readonly workspaceMode: WorkspaceMode;
  readonly baseRef: string;
  readonly providers: readonly ServerProvider[];
  readonly instanceId: string;
  readonly models: ServerProvider["models"];
  readonly model: string;
  readonly optionDescriptors: readonly ProviderOptionDescriptor[];
  readonly runtimeMode: string;
  readonly interactionMode: ProviderInteractionMode;
  readonly setters: {
    readonly machine: (value: string) => void;
    readonly project: (value: string) => void;
    readonly workspace: (value: string) => void;
    readonly branch: (value: string) => void;
    readonly provider: (value: string) => void;
    readonly model: (value: string) => void;
    readonly traits: (value: string) => void;
    readonly access: (value: string) => void;
    readonly mode: (value: string) => void;
  };
}

function workspaceRows(input: NewThreadRowsInput): FormRowSpec[] {
  if (!input.isGitProject) return [];
  return [
    formRow({
      id: "workspace",
      key: "w",
      items: workspaceModeItems(input.refs),
      value: input.workspaceMode,
      set: input.setters.workspace,
    }),
    ...(input.workspaceMode === "worktree"
      ? [
          formRow({
            id: "branch",
            key: "b",
            items: branchItems(input.refs),
            value: input.baseRef,
            set: input.setters.branch,
          }),
        ]
      : []),
  ];
}

function machineRows(input: NewThreadRowsInput): FormRowSpec[] {
  if (!input.showMachines) return [];
  return [
    formRow({
      id: "machine",
      key: "e",
      items: machineItems(input.machines, input.canConnectSsh),
      value: input.environmentId,
      set: input.setters.machine,
    }),
  ];
}

function traitsRows(input: NewThreadRowsInput): FormRowSpec[] {
  if (input.optionDescriptors.length === 0) return [];
  return [
    formRow({
      id: "traits",
      key: "t",
      items: buildModelOptionPickerItems(input.optionDescriptors),
      value: currentModelOptionPickerValue(input.optionDescriptors),
      set: input.setters.traits,
    }),
  ];
}

/** Builds the new-thread form's rows in screen order. */
export function buildNewThreadRows(input: NewThreadRowsInput): FormRowSpec[] {
  const { setters } = input;
  const activeProvider = input.providers.find((entry) => entry.instanceId === input.instanceId);
  return [
    ...machineRows(input),
    formRow({
      id: "project",
      key: "p",
      items: projectItems(input.projects, input.scratchRoot),
      value: input.projectId,
      set: setters.project,
    }),
    ...workspaceRows(input),
    formRow({
      id: "provider",
      key: "v",
      items: providerItems(input.providers),
      value: input.instanceId,
      set: setters.provider,
    }),
    formRow({ id: "model", key: "m", items: modelItems(input.models), value: input.model, set: setters.model }),
    ...traitsRows(input),
    formRow({
      id: "access",
      key: "a",
      items: runtimeModeItems(activeProvider),
      value: input.runtimeMode,
      set: setters.access,
    }),
    formRow({
      id: "mode",
      key: "P",
      items: INTERACTION_MODES,
      value: input.interactionMode,
      set: setters.mode,
    }),
  ];
}

/** Row values that are not a machine, project, or provider. */
export const SCRATCH = "scratch";
export const ADD = "add";
export const CONNECT = "connect";
export const SETUP = "setup";

/** Where a remote machine is: its address, or its kind. Local machines need no note. */
export const machineNote = (machine: Machine): string | undefined =>
  machine.kind === "local" ? undefined : (machine.address ?? machine.kind);

function machineItems(machines: readonly Machine[], canConnect: boolean): PickerItem[] {
  return [
    ...machines.map((machine) => {
      const detail = machineNote(machine);
      return { value: machine.id, label: machine.label, ...(detail ? { detail } : {}) };
    }),
    ...(canConnect
      ? [{ value: CONNECT, label: copy("agents.form.connect_ssh"), detail: copy("agents.form.ssh_config") }]
      : []),
  ];
}

/** The projects to offer: live ones, pinned first, then by latest activity, then by name. */
export function orderProjects(shell: ShellView, scratchRoot: string | null): Project[] {
  const activity = new Map<string, number>();
  for (const thread of shell.threads) {
    const at = DateTime.toEpochMillis(thread.updatedAt);
    if (at > (activity.get(thread.projectId) ?? 0)) activity.set(thread.projectId, at);
  }
  return shell.projects
    .filter((project) => !project.archivedAt && project.workspaceRoot !== scratchRoot)
    .toSorted(
      (a, b) =>
        Number(Boolean(b.pinnedAt)) - Number(Boolean(a.pinnedAt)) ||
        (activity.get(b.id) ?? 0) - (activity.get(a.id) ?? 0) ||
        a.title.localeCompare(b.title),
    );
}

function projectItems(projects: readonly Project[], scratchRoot: string | null): PickerItem[] {
  return [
    ...projects.map((project) => ({
      value: project.id,
      label: project.title,
      detail: project.workspaceRoot,
    })),
    ...(scratchRoot ? [{ value: SCRATCH, label: copy("agents.form.no_project"), detail: scratchRoot }] : []),
    { value: ADD, label: copy("agents.form.add_folder"), detail: "A" },
  ];
}

const providerItems = (providers: readonly ServerProvider[]): PickerItem[] => [
  ...providers.map((entry) => ({
    value: entry.instanceId,
    label: entry.displayName ?? entry.instanceId,
    detail: copy("agents.form.model_count", { count: entry.models.length }),
  })),
  { value: SETUP, label: copy("agents.form.setup_providers"), detail: "S" },
];

const modelItems = (models: ServerProvider["models"]): PickerItem[] =>
  models.map((entry) => ({
    value: entry.slug,
    label: entry.name,
    ...(entry.isDefault ? { detail: copy("agents.form.default_model") } : {}),
  }));

/** A provider's default model, else its first. */
export const defaultModel = (models: ServerProvider["models"]): string =>
  (models.find((entry) => entry.isDefault) ?? models[0])?.slug ?? "";
