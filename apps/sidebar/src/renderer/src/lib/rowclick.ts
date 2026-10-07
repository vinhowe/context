// A click on an entry's row: in the open editor it's the editor's (it keeps the keyboard), on a
// link it opens in the browser, and anywhere else it selects the row.
import { used } from "./usage";

export function rowClick(e: MouseEvent, select: () => void): void {
  const target = e.target as HTMLElement;
  if (target.closest(".cm-editor")) return;
  const a = target.closest("a");
  if (a?.href) {
    e.preventDefault();
    used("open.link", "click");
    window.sidebar.openExternal(a.href);
    return;
  }
  used("click.row", "click");
  select();
}
