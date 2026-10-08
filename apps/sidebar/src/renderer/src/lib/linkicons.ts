// Each web link in a written entry gets its site's icon before it, inline, as Obsidian's favicon
// plugins do. Main fetches icons from the sites themselves and keeps them (links.ts); here each
// site is asked once a session and its icon drawn when it arrives.
const asked = new Map<string, Promise<string | null>>();

function iconOf(href: string): Promise<string | null> {
  let host: string;
  try {
    host = new URL(href).host;
  } catch {
    return Promise.resolve(null);
  }
  let p = asked.get(host);
  if (!p) asked.set(host, (p = window.sidebar.linkIcon(href)));
  return p;
}

/** Icons before the web links under `el` that don't have one yet. */
function addIcons(el: HTMLElement): void {
  for (const a of el.querySelectorAll<HTMLAnchorElement>('a[href^="http"]')) {
    if (a.querySelector(".link-icon")) continue;
    void iconOf(a.href).then((src) => {
      if (!src || !a.isConnected || a.querySelector(".link-icon")) return;
      const img = document.createElement("img");
      img.className = "link-icon";
      img.alt = "";
      img.src = src;
      a.prepend(img);
    });
  }
}

/** On a rendered entry: its links' icons, again whenever it's rendered anew (`html`). */
export function linkIcons(el: HTMLElement, _html: string): { update: (html: string) => void } {
  addIcons(el);
  return { update: () => addIcons(el) };
}
