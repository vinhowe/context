import type { Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import type { CardStyle, TextFont } from "#lib/wasm/bridge";

/** Tailwind font utility class matching each curated `TextFont` voice. */
export function fontClassForVoice(font: TextFont): string {
  switch (font) {
    case "serif":
      return "font-prose";
    case "sans":
      return "font-sans";
    case "rounded":
      return "font-rounded";
    case "sketch":
      return "font-sketch";
    case "mono":
      return "font-mono";
  }
}

function cssFontForVoice(font: TextFont): string {
  switch (font) {
    case "serif":
      return "var(--font-prose)";
    case "sans":
      return "var(--font-sans)";
    case "rounded":
      return "var(--font-rounded)";
    case "sketch":
      return "var(--font-sketch)";
    case "mono":
      return "var(--font-mono)";
  }
}

function headingStyle(
  fontFamily: string,
  px: number,
  lineHeight: string,
  letterSpacing: string,
): Record<string, string> {
  return { fontFamily, fontSize: `${px}px`, fontWeight: "600", letterSpacing, lineHeight, fontSizeAdjust: "none" };
}

/** Zoom-scaled CodeMirror 6 theme matching `CardLayer.svelte` typography & pure achromatic tokens. */
export function buildLivePreviewTheme(zoom: number, style: CardStyle): Extension {
  const base = style.base_font_size || 14;
  const padY = (style.chrome === "loose" ? 4 : 14) * zoom;
  const padX = (style.chrome === "loose" ? 6 : 16) * zoom;
  const headFont = style.font === "serif" ? "var(--font-sans)" : cssFontForVoice(style.font);
  return EditorView.theme({
    "&": {
      backgroundColor: "transparent",
      color: "var(--color-foreground)",
      fontFamily: cssFontForVoice(style.font),
      fontSize: `${base * zoom}px`,
      lineHeight: "1.45",
      textAlign: style.align,
    },
    "&.cm-focused": { outline: "none" },
    ".cm-scroller": { overflow: "visible", fontFamily: "inherit" },
    ".cm-content": {
      padding: `${padY}px ${padX}px`,
      caretColor: "var(--color-foreground)",
      fontSizeAdjust: style.font === "serif" ? "0.517" : "none",
    },
    ".cm-line": { padding: "0" },
    ".cm-lp-h1": headingStyle(headFont, base * 1.5 * zoom, "1.32", "-0.025em"),
    ".cm-lp-h2": headingStyle(headFont, base * 1.25 * zoom, "1.35", "-0.025em"),
    ".cm-lp-h3": headingStyle(headFont, base * 1.07 * zoom, "1.35", "-0.02em"),
    ".cm-lp-syntax": { opacity: "0.42", fontFamily: "var(--font-mono)", fontSize: "0.85em" },
    ".cm-lp-bullet": { opacity: "0.65" },
    ".cm-lp-code": {
      fontFamily: "var(--font-mono)",
      fontSize: "0.88em",
      fontSizeAdjust: "none",
      backgroundColor: "var(--color-muted)",
      borderRadius: `${4 * zoom}px`,
      padding: `0 ${4 * zoom}px`,
    },
    ".cm-lp-math-src": {
      fontFamily: "var(--font-mono)",
      fontSize: "0.88em",
      fontSizeAdjust: "none",
      color: "var(--color-muted-foreground)",
    },
  });
}
