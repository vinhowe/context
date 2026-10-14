// The off-ramp's "top so far": the reading list as your choices rank it now, a page at a time
// (pane/rank.ts gives the page), numbered, each the first line of its words with its links
// (linked.ts); its chevrons or [ ] turn the page.
import { icon } from "./icons";
import { isPieces, linked } from "./linked";
import type { Piece } from "./pane/words";

interface Item {
  words: Piece[];
}

export interface Page {
  items: Item[];
  page: number;
  pages: number;
  /** The number of the page's first. */
  first: number;
  /** The list's name. */
  list: string;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const isItem = (v: unknown): v is Item => isRecord(v) && isPieces(v.words);

export function pageOf(v: unknown): Page | null {
  if (!isRecord(v) || !Array.isArray(v.items)) return null;
  const { page, pages, first, list } = v;
  if (typeof page !== "number" || typeof pages !== "number" || typeof first !== "number") return null;
  if (typeof list !== "string") return null;
  return { items: (v.items as unknown[]).filter(isItem), page, pages, first, list };
}

export const TOP_CSS = `.top{width:100%;max-width:820px;margin-top:10px;border-top:1px solid rgb(128 128 128/.25);padding-top:10px}
.tophead{display:flex;align-items:center;gap:8px;font-size:12px;opacity:.6}
.tophead span{flex:1}
.tophead button{font:600 12px/1 -apple-system,system-ui,sans-serif;padding:3px 8px;border-radius:6px;cursor:pointer;border:1px solid currentColor;background:transparent;color:inherit}
ol{margin:6px 0 0;padding-left:28px;font-size:14px}
li{padding:2px 0}li a{color:inherit;font-weight:600;text-decoration:none}li a:hover{text-decoration:underline}`;

/** The list's place on the cover: its heading with the page's turns, and the page. */
export function topList(turn: (by: number) => void): { el: HTMLElement; show: (p: Page | null) => void } {
  const el = document.createElement("div");
  el.className = "top";
  const head = document.createElement("div");
  head.className = "tophead";
  const words = document.createElement("span");
  const prev = document.createElement("button");
  prev.append(icon("chevron-left"));
  prev.title = "Earlier ([)";
  prev.addEventListener("click", () => {
    turn(-1);
  });
  const next = document.createElement("button");
  next.append(icon("chevron-right"));
  next.title = "Later (])";
  next.addEventListener("click", () => {
    turn(1);
  });
  head.append(words, prev, next);
  const list = document.createElement("ol");
  el.append(head, list);
  return {
    el,
    show: (p) => {
      el.hidden = !p?.items.length;
      if (!p) return;
      const of = p.pages > 1 ? `, ${String(p.page + 1)} of ${String(p.pages)}` : "";
      words.textContent = `Top of ${p.list} so far${of}`;
      prev.disabled = p.page === 0;
      next.disabled = p.page >= p.pages - 1;
      list.start = p.first;
      list.replaceChildren(
        ...p.items.map((it) => {
          const li = document.createElement("li");
          li.append(...linked(it.words));
          return li;
        }),
      );
    },
  };
}
