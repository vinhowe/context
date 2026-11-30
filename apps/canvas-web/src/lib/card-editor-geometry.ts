import type { EditSessionView } from "#lib/wasm/types";

/**
 * Identity & typographic mount key for `CardEditorOverlay`.
 * Deliberately excludes spatial pose (`screen_x`, `screen_y`, `screen_width`, `screen_height`,
 * `rotation_rad`, `use_upright_lens`) so remote peer drags/rotations move the DOM overlay smoothly
 * without recreating the CodeMirror instance or dropping caret/IME state.
 */
export function editorMountKey(session: EditSessionView): string {
  const s = session.style;
  return `${session.node_id}:${Math.round(session.zoom * 100)}:${s.chrome}:${s.sizing}:${s.font}:${s.align}:${Math.round(s.base_font_size)}`;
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
  const minW = isLoose ? Math.max(16, session.style.base_font_size) * z : 220 * z;
  const minH = isLoose ? session.screen_height : 120 * z;
  const width = Math.max(session.screen_width, minW);
  const height = Math.max(session.screen_height, minH);
  const widthDecl = isAutoWidth ? `width:max-content;min-width:${width}px;` : `width:${width}px;`;
  if (session.use_upright_lens) {
    const lensW = Math.max(width, 280);
    const lensWidthDecl = isAutoWidth ? `width:max-content;min-width:${lensW}px;` : `width:${lensW}px;`;
    const cx = session.screen_x + session.screen_width * 0.5;
    const cy = session.screen_y + session.screen_height * 0.5;
    return `${lensWidthDecl}min-height:${Math.max(height, 44)}px;border-radius:${radius}px;transform:translate3d(${cx}px,${cy}px,0) translate(-50%,-50%);`;
  }
  return `${widthDecl}min-height:${height}px;border-radius:${radius}px;transform:translate3d(${session.screen_x}px,${session.screen_y}px,0);`;
}
