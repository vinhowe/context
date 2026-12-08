import { oklchToCss } from "./color.ts";
import { resolveCardPadPx } from "./selection-style.ts";
import type { EditSessionView } from "./wasm/types.ts";

/**
 * Mount-identity key for `CardEditorOverlay`.
 * Strictly tracks `node_id` so style, font-size, alignment, sizing-mode, and zoom changes
 * reconfigure the live CodeMirror compartments in-place without tearing down DOM focus,
 * firing a spurious `focusout` (which would auto-delete unwritten text), or dropping IME/history.
 */
export function editorMountKey(session: EditSessionView): string {
  return session.node_id;
}

/** Presentation key governing live CodeMirror compartment reconfiguration without view teardown. */
export function editorPresentationKey(session: EditSessionView): string {
  const s = session.style;
  return `${Math.round(session.zoom * 100)}:${s.chrome}:${s.sizing}:${s.font}:${s.align}:${s.vertical_align ?? "top"}:${s.shape ?? "rect"}:${Math.round(s.base_font_size)}`;
}

function editorDimDecls(isAutoWidth: boolean, isFixed: boolean, width: number, height: number): string {
  const wDecl = isAutoWidth ? `width:max-content;min-width:${width}px;` : `width:${width}px;`;
  const hDecl = isFixed ? `height:${height}px;max-height:${height}px;` : `min-height:${height}px;`;
  return `${wDecl}${hDecl}`;
}

function editorFillDecl(session: EditSessionView): string {
  if (session.style.chrome === "loose" || !session.fill) return "";
  const fg = session.fill.l >= 0.58 ? "oklch(0.18 0 0)" : "oklch(0.945 0 0)";
  return `background-color:${oklchToCss(session.fill)};color:${fg};`;
}

/**
 * Compute GPU-composited (`translate3d`) inline CSS for the Focus-Swap `CardEditorOverlay` container.
 * Pairs with `fixed top-0 left-0` so 60/120Hz remote peer drags avoid layout reflow.
 */
export function editorBoxStyle(session: EditSessionView): string {
  const isLoose = session.style.chrome === "loose";
  const z = session.zoom;
  const radius = isLoose ? 4 * z : 12 * z;
  const isAutoWidth = session.style.sizing === "auto_width";
  const isFixed = session.style.sizing === "fixed";
  const nonLooseMinW = isFixed ? session.screen_width : 120 * z;
  const minW = isLoose ? Math.max(16, session.style.base_font_size) * z : nonLooseMinW;
  const minH = isLoose || isFixed ? session.screen_height : 120 * z;
  const width = Math.max(session.screen_width, minW);
  const height = Math.max(session.screen_height, minH);
  const worldWidth = width / Math.max(z, 0.01);
  const padXDecl = `--card-pad-x:${resolveCardPadPx(session.style, worldWidth).x * z}px;`;
  const fillDecl = editorFillDecl(session);
  if (session.use_upright_lens) {
    const dims = editorDimDecls(isAutoWidth, isFixed, Math.max(width, 280), Math.max(height, 44));
    const cx = session.screen_x + session.screen_width * 0.5;
    const cy = session.screen_y + session.screen_height * 0.5;
    return `${dims}${padXDecl}${fillDecl}border-radius:${radius}px;transform:translate3d(${cx}px,${cy}px,0) translate(-50%,-50%);`;
  }
  const rotSuffix = Math.abs(session.rotation_rad) > 1e-4 ? ` rotate(${session.rotation_rad}rad)` : "";
  const dims = editorDimDecls(isAutoWidth, isFixed, width, height);
  return `${dims}${padXDecl}${fillDecl}border-radius:${radius}px;transform:translate3d(${session.screen_x}px,${session.screen_y}px,0)${rotSuffix};`;
}
