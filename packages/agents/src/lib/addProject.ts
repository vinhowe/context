/**
 * The full app's add-project browser, from the new-thread form: type a path, Tab completes, Enter
 * goes into a folder or adds it. A folder that is already a project opens it (restoring it if
 * archived); a new one becomes a project.
 */
import type { ProjectId } from "@t3tools/contracts";
import { getAddProjectInitialQuery } from "@t3tools/client-runtime/operations/projects";
import { inferProjectTitleFromPath } from "@t3tools/client-runtime/state/projects";

import { nav } from "../keys/nav.svelte";
import { copy } from "./copy";
import { ADD_ROW, chooseFolder, folderSource, type FolderChoice } from "./folders";
import { addProject, folderListing, unarchiveProject, type EnvironmentId, type Project } from "./t3";

export interface AddProjectOptions {
  readonly environmentId: EnvironmentId;
  readonly baseDirectory: string | undefined;
  readonly projects: () => readonly Project[];
  /** The project to choose, before the server's list may show it. */
  readonly onProject: (id: string) => void;
  /** The add failed; nothing is arriving after all. */
  readonly onFailed: () => void;
}

export function openAddProject(options: AddProjectOptions) {
  nav.openPicker({
    title: copy("agents.form.add_project_title"),
    items: [],
    query: getAddProjectInitialQuery(options.baseDirectory),
    source: folderSource({
      listing: (directoryPath) => folderListing(options.environmentId, directoryPath),
      projects: options.projects,
    }),
    onPick: (value) => {
      if (value.startsWith(ADD_ROW))
        void useFolder(options, chooseFolder(value.slice(ADD_ROW.length), options.projects()));
    },
  });
}

async function useFolder(options: AddProjectOptions, choice: FolderChoice) {
  try {
    if (choice.type === "existing") {
      options.onProject(choice.project.id);
      if (choice.project.archivedAt) await unarchiveProject(options.environmentId, choice.project.id as ProjectId);
      nav.message = copy("agents.form.project_chosen", { title: choice.project.title });
    } else {
      const title = inferProjectTitleFromPath(choice.path);
      options.onProject(await addProject(options.environmentId, { workspaceRoot: choice.path, title }));
      nav.message = copy("agents.form.project_added", { title });
    }
    nav.point("form", "provider");
  } catch (error) {
    options.onFailed();
    nav.message = copy("agents.form.add_failed", { error: error instanceof Error ? error.message : String(error) });
  }
}
