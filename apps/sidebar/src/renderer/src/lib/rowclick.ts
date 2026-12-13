// A click on an entry's row: in the open editor it's the editor's (it keeps the keyboard), on a
// reference's chip it goes to that entry, on a link it opens in the browser, and anywhere else it
// selects the row.
import { sidebar } from "$lib/ipc";
import { goToEntry } from "./goto";
import { used } from "./usage";

/** A click on a reference's chip: to its entry. True if it was one. */
export function followRef(e: MouseEvent): boolean {
  const ref = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-ref]")?.dataset.ref;
  if (!ref || (e.target as HTMLElement).closest(".cm-editor")) return false;
  e.preventDefault();
  e.stopPropagation();
  used("ref.follow", "click");
  void goToEntry(ref);
  return true;
}

export function rowClick(e: MouseEvent, select: (e: MouseEvent) => void): void {
  const target = e.target as HTMLElement;
  if (target.closest(".cm-editor")) return;
  if (followRef(e)) return;
  const a = target.closest("a");
  if (a?.href) {
    e.preventDefault();
    used("open.link", "click");
    sidebar.openExternal(a.href);
    return;
  }
  used("click.row", "click");
  select(e);
}
