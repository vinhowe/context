/**
 * Project and filesystem operations against the T3 server, re-exported through `lib/t3.ts`.
 */
import { createFilesystemEnvironmentAtoms } from "@t3tools/client-runtime/state/filesystem";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import {
  CommandId,
  ProjectId,
  WS_METHODS,
  type EnvironmentId,
  type FilesystemBrowseEntry,
  type ProjectEntry,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";

import { read, registry } from "./atoms.svelte";
import { settle } from "./commands";
import { runtime } from "./runtime";

const filesystem = createFilesystemEnvironmentAtoms(runtime);
const searchEntries = createEnvironmentRpcQueryAtomFamily(runtime, {
  label: "lite:projects:search-entries",
  tag: WS_METHODS.projectsSearchEntries,
  staleTimeMs: 15_000,
});
const mutateProject = createEnvironmentRpcCommand(runtime, {
  label: "lite:mutate-project",
  tag: WS_METHODS.projectsMutate,
});
const ensureScratch = createEnvironmentRpcCommand(runtime, {
  label: "lite:ensure-scratch",
  tag: WS_METHODS.projectsEnsureScratch,
});

const newCommandId = () => CommandId.make(crypto.randomUUID());

export interface FolderListing {
  /** The folder listed, as an absolute path on the server; null until it answers. */
  readonly directory: string | null;
  readonly entries: readonly FilesystemBrowseEntry[];
  readonly status: "loading" | "ready" | "failed";
}

/** The subfolders of `directoryPath` (`~/`, `/srv/`), listed by the server. Reactive. */
export function folderListing(id: EnvironmentId, directoryPath: string): FolderListing {
  const result = read(filesystem.browse({ environmentId: id, input: { partialPath: directoryPath } }));
  if (AsyncResult.isSuccess(result)) {
    return { directory: result.value.parentPath, entries: result.value.entries, status: "ready" };
  }
  return {
    directory: null,
    entries: [],
    status: AsyncResult.isFailure(result) ? "failed" : "loading",
  };
}

/** Adds a folder as a project, creating the folder if it is missing, as the full app does. */
export async function addProject(
  id: EnvironmentId,
  input: { workspaceRoot: string; title: string },
): Promise<ProjectId> {
  const projectId = ProjectId.make(crypto.randomUUID());
  await settle(
    runAtomCommand(registry, mutateProject, {
      environmentId: id,
      input: {
        type: "project.create",
        commandId: newCommandId(),
        projectId,
        title: input.title,
        workspaceRoot: input.workspaceRoot,
        createWorkspaceRootIfMissing: true,
        defaultModelSelection: null,
      },
    }),
  );
  return projectId;
}

export function unarchiveProject(id: EnvironmentId, projectId: ProjectId) {
  return settle(
    runAtomCommand(registry, mutateProject, {
      environmentId: id,
      input: { type: "project.update", commandId: newCommandId(), projectId, archived: false },
    }),
  );
}

/** The server's Scratch project, for a thread with no project; created on first use. */
export async function scratchProject(id: EnvironmentId): Promise<ProjectId> {
  const result = await settle(runAtomCommand(registry, ensureScratch, { environmentId: id, input: {} }));
  return result.projectId;
}

export interface WorkspaceEntrySearchResult {
  readonly status: "loading" | "ready" | "failed";
  readonly entries: readonly ProjectEntry[];
  readonly truncated: boolean;
}

const EMPTY_SEARCH: WorkspaceEntrySearchResult = { status: "loading", entries: [], truncated: false };

/** Searches files and folders inside a workspace directory on the T3 server. Reactive. */
export function searchWorkspaceEntries(
  id: EnvironmentId,
  cwd: string,
  query: string,
  limit = 20,
): WorkspaceEntrySearchResult {
  const result = read(searchEntries({ environmentId: id, input: { cwd, query: query.trim(), limit } }));
  if (AsyncResult.isSuccess(result)) {
    return { status: "ready", entries: result.value.entries, truncated: result.value.truncated };
  }
  return AsyncResult.isFailure(result) ? { ...EMPTY_SEARCH, status: "failed" } : EMPTY_SEARCH;
}
