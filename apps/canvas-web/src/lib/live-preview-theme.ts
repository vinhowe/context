import type { Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { getStyleSchema, getVoiceSpec } from "./selection-style.ts";
import type { CardStyle, TextFont } from "#lib/wasm/bridge";

/** Tailwind font utility class matching each curated `TextFont` voice. */
export function fontClassForVoice(font: TextFont): string {
  switch (font) {
    case "serif":
      return "font-serif";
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
      return "var(--font-serif)";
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
  px: number,
  lineHeight: string,
  fontWeight: string,
  letterSpacing: string,
): Record<string, string> {
  return { fontFamily: "inherit", fontSize: `${px}px`, fontWeight, letterSpacing, lineHeight };
}

/** Zoom-scaled CodeMirror 6 theme matching GPU canvas card typography & pure achromatic tokens. */
export function buildLivePreviewTheme(zoom: number, style: CardStyle): Extension {
  const schema = getStyleSchema();
  const voice = getVoiceSpec(style.font, schema);
  const [h1Scale, h2Scale, h3Scale] = schema.headingScales;
  const lineHeight = String(schema.proseLineHeightEm);
  const headingWeight = String(voice?.boldWeight ?? 600);
  const headingTracking = `${voice?.headingTrackingEm ?? 0}em`;
  const base = style.base_font_size || 14;
  const padY = (style.chrome === "loose" ? 0 : 14) * zoom;
  const padX = (style.chrome === "loose" ? 2 : 16) * zoom;
  const isFixed = style.sizing === "fixed";
  return EditorView.theme({
    "&": {
      backgroundColor: "transparent",
      color: "var(--color-foreground)",
      fontFamily: cssFontForVoice(style.font),
      fontSize: `${base * zoom}px`,
      fontSizeAdjust: String(schema.targetXHeight),
      lineHeight,
      textAlign: style.align,
      ...(isFixed ? { height: "100%", maxHeight: "100%" } : {}),
    },
    "&.cm-focused": { outline: "none" },
    ".cm-scroller": {
      ...(isFixed ? { overflowX: "hidden", overflowY: "auto" } : { overflow: "visible" }),
      fontFamily: "inherit",
      lineHeight: "inherit",
    },
    ".cm-lineWrapping": { whiteSpace: "pre-wrap", wordBreak: "normal" },
    ".cm-content": {
      padding: `${padY}px ${padX}px`,
      caretColor: "var(--color-foreground)",
    },
    ".cm-line": { padding: "0" },
    ".cm-lp-h1": headingStyle(base * h1Scale * zoom, lineHeight, headingWeight, headingTracking),
    ".cm-lp-h2": headingStyle(base * h2Scale * zoom, lineHeight, headingWeight, headingTracking),
    ".cm-lp-h3": headingStyle(base * h3Scale * zoom, lineHeight, headingWeight, headingTracking),
    ".cm-lp-syntax": { opacity: "0.42", fontFamily: "var(--font-mono)", fontSize: "0.85em" },
    ".cm-lp-bullet": { opacity: "0.65" },
    ".cm-lp-code": {
      fontFamily: "var(--font-mono)",
      fontSize: "0.88em",
      backgroundColor: "var(--color-muted)",
      borderRadius: `${4 * zoom}px`,
      padding: `0 ${4 * zoom}px`,
    },
    ".cm-lp-math-src": {
      fontFamily: "var(--font-mono)",
      fontSize: "0.88em",
      color: "var(--color-muted-foreground)",
    },
  });
}
