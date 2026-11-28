// Each web link in a written entry gets its site's icon before it, inline, as Obsidian's favicon
// plugins do. Main fetches icons from the sites themselves and keeps them (links.ts); here each
// site is asked once a session and its icon drawn when it arrives.
import { createLinkIconApplicator } from "@context/editor";

const applyIcons = createLinkIconApplicator((url) => window.sidebar.linkIcon(url));

/** On a rendered entry: its links' icons, again whenever it's rendered anew (`html`). */
export function linkIcons(el: HTMLElement, _html: string): { update: (html: string) => void } {
  applyIcons(el);
  return { update: () => applyIcons(el) };
}
