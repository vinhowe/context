/**
 * The add-project folder browser, as a picker source. It follows the full app's add-project
 * palette: the query is a path (`~/`, `/srv/`), the rows are that folder's subfolders, filtered by
 * what follows the last separator, and Tab completes like a shell. Enter on a folder goes into
 * it; Enter on the first row adds the typed path, creating the folder if it is missing.
 */
import {
  filterFilesystemBrowseEntries,
  getFilesystemBrowsePath,
  getFilesystemBrowseTabCompletion,
} from "@t3tools/client-runtime/state/filesystem";
import {
  appendBrowsePathSegment,
  findProjectByPath,
  getBrowseParentPath,
  resolveProjectPathForDispatch,
} from "@t3tools/client-runtime/state/projects";

import { copy, type Text } from "./copy";
import { fuzzyMatch, type FuzzyMatch } from "@context/ui/keys";
import type { PickerItem, PickerSource } from "../keys/picker";
import type { FolderListing } from "./t3";

/** Row values. The add row carries the path to add after the prefix. */
export const ADD_ROW = "add:";
const UP_ROW = "up";
const FOLDER_ROW = "folder:";

export interface KnownProject {
  readonly id: string;
  readonly title: string;
  readonly workspaceRoot: string;
  readonly archivedAt?: string | null | undefined;
}

/** What Enter on the add row does: open a project the path already belongs to, or add it. */
export type FolderChoice =
  { readonly type: "existing"; readonly project: KnownProject } | { readonly type: "new"; readonly path: string };

function joinPath(directory: string, name: string): string {
  const separator = directory.includes("\\") && !directory.includes("/") ? "\\" : "/";
  return directory.endsWith(separator) ? `${directory}${name}` : `${directory}${separator}${name}`;
}

/** The path the add row stands for: absolute once the server has listed the folder. */
export function targetPath(query: string, listing: FolderListing): string {
  const browse = getFilesystemBrowsePath(query);
  if (listing.directory !== null) {
    return browse.filterQuery === "" ? listing.directory : joinPath(listing.directory, browse.filterQuery);
  }
  // Not listed (yet, or the folder does not exist): the server resolves `~` itself.
  const platform = typeof navigator !== "undefined" ? navigator.platform : "Linux";
  return resolveProjectPathForDispatch(query, null, platform);
}

/** The folder above the query's, or null at the top. From `~/` it is home's parent. */
function parentQuery(query: string, listing: FolderListing): string | null {
  const browse = getFilesystemBrowsePath(query);
  if (!browse.isBrowsing) return null;
  if (browse.canBrowseUp && browse.parentPath) return browse.parentPath;
  return listing.directory === null ? null : getBrowseParentPath(listing.directory);
}

export function chooseFolder(path: string, projects: readonly KnownProject[]): FolderChoice {
  const project = findProjectByPath(projects, path);
  return project ? { type: "existing", project } : { type: "new", path };
}

const row = (item: PickerItem, positions: readonly number[] = []): FuzzyMatch<PickerItem> => ({
  item,
  score: 0,
  positions: [...positions],
});

/** What the add row says it will do: open or restore a project, wait, create, or add a path. */
function addDetail(choice: FolderChoice, listing: FolderListing, creates: boolean): Text {
  if (choice.type === "existing") {
    return copy(choice.project.archivedAt ? "agents.folders.restores" : "agents.folders.already_project");
  }
  if (listing.status === "loading") return copy("agents.folders.listing");
  return creates ? copy("agents.folders.creates") : choice.path;
}

/** The first row: Enter on it adds the typed path, or opens the project it already is. */
function addRow(query: string, listing: FolderListing, projects: readonly KnownProject[]): FuzzyMatch<PickerItem> {
  const browse = getFilesystemBrowsePath(query);
  const { exactEntry } = filterFilesystemBrowseEntries(listing.entries, browse.filterQuery);
  const path = targetPath(query, listing);
  const choice = chooseFolder(path, projects);
  const creates = listing.status === "failed" || (browse.filterQuery !== "" && !exactEntry);
  const shown = query.trim().replace(/(.)[\\/]+$/, "$1");
  return row({
    value: `${ADD_ROW}${path}`,
    label:
      choice.type === "existing"
        ? copy("agents.folders.open", { title: choice.project.title })
        : copy("agents.folders.add", { path: shown }),
    detail: addDetail(choice, listing, creates),
  });
}

/** The rows for a query: the add row, `..`, then the matching subfolders. */
export function folderRows(
  query: string,
  listing: FolderListing,
  projects: readonly KnownProject[],
): FuzzyMatch<PickerItem>[] {
  const browse = getFilesystemBrowsePath(query);
  if (!browse.isBrowsing) return [];
  const rows = [addRow(query, listing, projects)];
  if (browse.filterQuery === "" && parentQuery(query, listing) !== null) {
    rows.push(row({ value: UP_ROW, label: "..", detail: copy("agents.folders.parent") }));
  }
  const { visibleEntries } = filterFilesystemBrowseEntries(listing.entries, browse.filterQuery);
  for (const entry of visibleEntries) {
    const project = findProjectByPath(projects, entry.fullPath);
    const item = {
      value: `${FOLDER_ROW}${entry.name}`,
      label: `${entry.name}/`,
      ...(project ? { detail: copy("agents.folders.project") } : {}),
    };
    rows.push(row(item, fuzzyMatch(entry.name, browse.filterQuery)?.positions));
  }
  return rows;
}

/** A query's subfolder rows begin after the add row and `..`. */
function firstFolderIndex(rows: readonly FuzzyMatch<PickerItem>[]): number {
  return rows.findIndex((row) => row.item.value.startsWith(FOLDER_ROW));
}

export function folderSource(options: {
  readonly listing: (directoryPath: string) => FolderListing;
  readonly projects: () => readonly KnownProject[];
}): PickerSource {
  const listingFor = (query: string): FolderListing => {
    const browse = getFilesystemBrowsePath(query);
    return browse.isBrowsing && browse.directoryPath !== ""
      ? options.listing(browse.directoryPath)
      : { directory: null, entries: [], status: "failed" };
  };
  return {
    rows: (query) => folderRows(query, listingFor(query), options.projects()),
    // Typing a name lands on the best folder, so Enter goes into it; a bare folder path lands
    // on the add row, so Enter adds it.
    autoIndex: (query, rows) => {
      const first = firstFolderIndex(rows);
      return getFilesystemBrowsePath(query).filterQuery !== "" && first >= 0 ? first : 0;
    },
    enter: (query, item) => {
      if (item.value.startsWith(FOLDER_ROW)) {
        return appendBrowsePathSegment(query, item.value.slice(FOLDER_ROW.length));
      }
      if (item.value === UP_ROW) {
        return parentQuery(query, listingFor(query)) ?? query;
      }
      // Hold Enter while the folder is still listing, so a fast second Enter after going into
      // a folder cannot add it by accident.
      return listingFor(query).status === "loading" ? query : null;
    },
    // Like a shell: complete the common prefix, or go into the only match. A folder the reader
    // moved to wins; the folder the query landed on is the fallback when nothing completes.
    complete: (query, item, chosen) => {
      const into = item?.value.startsWith(FOLDER_ROW)
        ? appendBrowsePathSegment(query, item.value.slice(FOLDER_ROW.length))
        : null;
      if (chosen && into) return into;
      const browse = getFilesystemBrowsePath(query);
      if (!browse.isBrowsing) return null;
      const { visibleEntries } = filterFilesystemBrowseEntries(listingFor(query).entries, browse.filterQuery);
      const completion = getFilesystemBrowseTabCompletion(visibleEntries, browse.filterQuery);
      if (!completion) return into;
      return completion.isComplete
        ? appendBrowsePathSegment(query, completion.name)
        : `${browse.directoryPath}${completion.name}`;
    },
    empty: () => copy("agents.folders.empty"),
  };
}
