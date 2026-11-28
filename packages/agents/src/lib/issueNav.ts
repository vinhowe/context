/** Navigate directly to an issue by ID from any view (issues detail, notes, or thread chat). */
import { nav } from "../keys/nav.svelte";
import { tabForIssue } from "./issues-helpers";
import { issuesStore } from "./issues.svelte";
import { layout } from "./layout.svelte";
import { route } from "./route.svelte";

export function openIssueRef(id: string): boolean {
  const target = issuesStore.byId.get(id);
  if (!target) {
    nav.message = `Issue ${id} not found`;
    return false;
  }
  layout.closeDrawer();
  route.openIssues(tabForIssue(target, issuesStore.byId), target.id);
  nav.focus("issues");
  nav.point("issues", target.id);
  return true;
}
