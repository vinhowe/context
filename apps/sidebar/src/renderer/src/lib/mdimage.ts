// Pictures in the text while editing (imagerefs.ts), in live preview (mdlive.ts): a picture's
// reference is the picture itself on every line but the cursor's, as Obsidian shows one; on the
// cursor's line it's written out, to edit or delete.
import { Decoration, WidgetType } from "@codemirror/view";
import type { SyntaxNodeRef } from "@lezer/common";
import type { EditorState, Range } from "@codemirror/state";

class Picture extends WidgetType {
  constructor(readonly src: string) {
    super();
  }
  override eq(other: Picture): boolean {
    return other.src === this.src;
  }
  override toDOM(): HTMLElement {
    const img = document.createElement("img");
    img.src = this.src;
    img.alt = "";
    img.className = "cm-md-picture";
    return img;
  }
}

/** An image's address, if it's one this shows: the asset store's (served as asset://), or the web's. */
function srcOf(state: EditorState, n: SyntaxNodeRef): string | undefined {
  const url = n.node.getChild("URL");
  const address = url ? state.sliceDoc(url.from, url.to) : "";
  if (/^asset:[a-f0-9]{64}\.[a-z0-9]{1,8}$/.test(address)) return `asset://${address.slice("asset:".length)}`;
  return /^https?:\/\//.test(address) ? address : undefined;
}

/** The image node, drawn as its picture. */
export function picture(state: EditorState, n: SyntaxNodeRef): Range<Decoration> | undefined {
  const src = srcOf(state, n);
  return src ? Decoration.replace({ widget: new Picture(src) }).range(n.from, n.to) : undefined;
}
