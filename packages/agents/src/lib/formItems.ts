/**
 * What the new-thread form's pickers offer: machines, projects (ordered as the full app orders
 * them), providers, models and access levels. Pure: the form passes in what the server has.
 */
import * as DateTime from "effect/DateTime";

import type { PickerItem } from "../keys/picker";
import { copy, type Text } from "./copy";
import type { Project, ServerProvider, ShellView } from "./t3";
import type { Machine } from "./machines";

/** Row values that are not a machine or a project. */
export const SCRATCH = "scratch";
export const ADD = "add";
export const CONNECT = "connect";

export const ACCESS: readonly PickerItem[] = [
  { value: "full-access", label: copy("agents.access.full") },
  { value: "auto-accept-edits", label: copy("agents.access.ask_commands") },
  { value: "approval-required", label: copy("agents.access.ask_everything") },
];

/** Where a machine is: this one, or its address. */
export const machineNote = (machine: Machine): Text =>
  machine.kind === "local" ? copy("agents.machine.this_machine") : (machine.address ?? machine.kind);

export function machineItems(machines: readonly Machine[], canConnect: boolean): PickerItem[] {
  return [
    ...machines.map((machine) => ({ value: machine.id, label: machine.label, detail: machineNote(machine) })),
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

export function projectItems(projects: readonly Project[], scratchRoot: string | null): PickerItem[] {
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

export const providerItems = (providers: readonly ServerProvider[]): PickerItem[] =>
  providers.map((entry) => ({
    value: entry.instanceId,
    label: entry.displayName ?? entry.instanceId,
    detail: copy("agents.form.model_count", { count: entry.models.length }),
  }));

export const modelItems = (models: ServerProvider["models"]): PickerItem[] =>
  models.map((entry) => ({
    value: entry.slug,
    label: entry.name,
    ...(entry.isDefault ? { detail: copy("agents.form.default_model") } : {}),
  }));

/** A provider's default model, else its first. */
export const defaultModel = (models: ServerProvider["models"]): string =>
  (models.find((entry) => entry.isDefault) ?? models[0])?.slug ?? "";
