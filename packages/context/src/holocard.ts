// One card on the off-ramp, as a trading card is laid out: a name plate (the reading's name, its
// link), a bevelled picture window (the page's picture in a mat of the card's own foil; with none,
// the site's icon, full bleed, in the same mat), a type line (the site, its icon as the set symbol), a text box (the
// rest of the words; a stashed page, with none, its description), and a collector line (the list
// it's in, and its key). Built once a side and filled for each pair; the foil goes over it
// (holo/surface.ts), the turn under it (holo/tilt.ts).
import { nameAndRest } from "./cardwords";
import { linked } from "./linked";
import { dataUrl, pictureOf, type Shown } from "./shown";

export interface Slot {
  el: HTMLElement;
  tilt: HTMLElement;
  inner: HTMLElement;
  name: HTMLElement;
  art: HTMLElement;
  picture: HTMLImageElement;
  site: HTMLElement;
  mark: HTMLImageElement;
  text: HTMLElement;
  list: HTMLElement;
  canvas: HTMLCanvasElement;
  shadow: HTMLElement;
  shade: HTMLElement;
}

function part<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, ...kids: Node[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.className = cls;
  e.append(...kids);
  return e;
}

/** A side's card, empty, with its key on its collector line. */
export function slot(key: HTMLElement): Slot {
  const picture = part("img", "picture");
  picture.alt = "";
  const mark = part("img", "mark");
  mark.alt = "";
  const name = part("h2", "name plate");
  const art = part("div", "art mat", picture);
  const site = part("span", "");
  const text = part("div", "text");
  const list = part("span", "");
  const inner = part(
    "div",
    "inner",
    name,
    art,
    part("div", "type plate", site, mark),
    text,
    part("div", "foot", list, key),
  );
  const shade = part("div", "shade");
  const canvas = part("canvas", "");
  const tilt = part("div", "tilt", part("div", "face", inner, shade), canvas);
  const shadow = part("div", "shadow");
  const el = part("div", "card", shadow, tilt);
  for (const e of [shadow, art, shade, canvas]) e.setAttribute("aria-hidden", "true");
  return { el, tilt, inner, name, art, picture, site, mark, text, list, canvas, shadow, shade };
}

/** The card filled with a reading. */
export function fill(s: Slot, c: Shown): void {
  const { name, rest } = nameAndRest(c.words);
  s.name.replaceChildren(part("span", "", ...linked(name)));
  const words = rest.length
    ? linked(rest)
    : c.description
      ? [part("i", "", document.createTextNode(c.description))]
      : [];
  s.text.replaceChildren(...words);
  const pic = pictureOf(c);
  s.art.classList.toggle("icon", pic.kind === "none");
  s.art.classList.toggle("favicon", pic.kind === "icon");
  if (pic.src) s.picture.src = pic.src;
  else s.picture.removeAttribute("src");
  s.site.textContent = c.site ?? (c.url ? new URL(c.url).hostname.replace(/^www\./, "") : "");
  s.mark.hidden = !dataUrl(c.icon);
  if (dataUrl(c.icon)) s.mark.src = c.icon;
  s.list.textContent = c.from ?? "";
}
