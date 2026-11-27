import type { Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";

/** Zoom-scaled CodeMirror 6 theme matching `CardLayer.svelte` typography & pure achromatic tokens. */
export function buildLivePreviewTheme(zoom: number): Extension {
  const bodyPx = 14 * zoom;
  return EditorView.theme({
    "&": {
      backgroundColor: "transparent",
      color: "var(--color-foreground)",
      fontFamily: "var(--font-prose)",
      fontSize: `${bodyPx}px`,
      lineHeight: "1.45",
    },
    "&.cm-focused": { outline: "none" },
    ".cm-scroller": { overflow: "visible", fontFamily: "inherit" },
    ".cm-content": {
      padding: `${14 * zoom}px ${16 * zoom}px`,
      caretColor: "var(--color-foreground)",
      fontSizeAdjust: "0.517",
    },
    ".cm-line": { padding: "0" },
    ".cm-lp-h1": {
      fontFamily: "var(--font-sans)",
      fontSize: `${21 * zoom}px`,
      fontWeight: "600",
      letterSpacing: "-0.025em",
      lineHeight: "1.32",
      fontSizeAdjust: "none",
    },
    ".cm-lp-h2": {
      fontFamily: "var(--font-sans)",
      fontSize: `${17.5 * zoom}px`,
      fontWeight: "600",
      letterSpacing: "-0.025em",
      lineHeight: "1.35",
      fontSizeAdjust: "none",
    },
    ".cm-lp-h3": {
      fontFamily: "var(--font-sans)",
      fontSize: `${15 * zoom}px`,
      fontWeight: "600",
      letterSpacing: "-0.02em",
      lineHeight: "1.35",
      fontSizeAdjust: "none",
    },
    ".cm-lp-syntax": { opacity: "0.42", fontFamily: "ui-monospace, monospace", fontSize: "0.85em" },
    ".cm-lp-bullet": { opacity: "0.65" },
    ".cm-lp-code": {
      fontFamily: "ui-monospace, monospace",
      fontSize: "0.88em",
      fontSizeAdjust: "none",
      backgroundColor: "var(--color-muted)",
      borderRadius: `${4 * zoom}px`,
      padding: `0 ${4 * zoom}px`,
    },
    ".cm-lp-math-src": {
      fontFamily: "ui-monospace, monospace",
      fontSize: "0.88em",
      fontSizeAdjust: "none",
      color: "var(--color-muted-foreground)",
    },
  });
}
