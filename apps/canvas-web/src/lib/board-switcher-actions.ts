import { parseTagsInput, type SwitcherFormState } from "./board-switcher-model.ts";
import {
  type BoardSummary,
  createBoard,
  createFolder,
  deleteBoard,
  deleteFolder,
  updateBoard,
  updateFolder,
} from "./boards-api.ts";

export interface SwitcherSubmitOutcome {
  switchedBoardId?: string;
  deletedActiveBoardId?: string;
}

/** Execute a board/folder create, edit, or delete confirmation form against the owner API. */
export async function submitSwitcherForm(
  form: SwitcherFormState,
  activeBoardId: string,
): Promise<SwitcherSubmitOutcome> {
  if (form.kind === "create_board") {
    const title = form.title.trim();
    const created = await createBoard({
      ...(title ? { title } : {}),
      parent_folder_id: form.folderId,
      tags: parseTagsInput(form.tagsText),
    });
    return { switchedBoardId: created.id };
  }
  if (form.kind === "edit_board") {
    const title = form.title.trim();
    await updateBoard(form.board.id, {
      ...(title ? { title } : {}),
      parent_folder_id: form.folderId,
      tags: parseTagsInput(form.tagsText),
    });
    return {};
  }
  if (form.kind === "confirm_delete_board") {
    await deleteBoard(form.board.id);
    return form.board.id === activeBoardId ? { deletedActiveBoardId: form.board.id } : {};
  }
  if (form.kind === "create_folder") {
    await createFolder({ name: form.name.trim() });
    return {};
  }
  if (form.kind === "rename_folder") {
    await updateFolder(form.folder.id, { name: form.name.trim() });
    return {};
  }
  await deleteFolder(form.folder.id);
  return {};
}

/** Toggle archive state on a board. */
export async function toggleBoardArchived(board: BoardSummary): Promise<BoardSummary> {
  return updateBoard(board.id, { archived: !board.archived });
}
