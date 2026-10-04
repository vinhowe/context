// @note-agent/widget — the widget SDK. A vault app (`vault/apps/<name>/view.svelte`) imports
// this to get its data in and (eventually) its edits out, without ever touching the vault,
// the server, or Node directly. The widget runs in a sandboxed iframe; the SDK is its only
// door, and it speaks exactly one protocol to the host over postMessage.
//
// STATUS: the data-in half (`rows`) and the standalone mock harness are implemented. The
// effects-out half (put_row/put_raw) is a thin sender only — the HOST-SIDE reference monitor
// (origin checks, the capability envelope from widget.yaml, write-through-on-commit + CAS) is
// deliberately NOT built yet; it's the subject of a security red-team. Until the host lands,
// treat put_* as proposals that a trusted host must validate. Never widen this file to do I/O
// itself — that would defeat the sandbox.

import { writable, type Writable } from "svelte/store";

/** A projected row from the note's lens (opaque to the widget beyond its declared columns). */
export type Row = Record<string, unknown>;

/** Messages the host sends down into the widget. */
interface HostToWidget {
  type: "rows";
  rows: Row[];
}
const isHostToWidget = (m: unknown): m is HostToWidget =>
  typeof m === "object" && m !== null && "type" in m && m.type === "rows" && "rows" in m && Array.isArray(m.rows);
/** Messages the widget sends up to the host (all subject to host-side capability checks). */
type WidgetToHost =
  | { type: "ready" }
  | { type: "put_row"; row: Row }
  | { type: "put_raw"; text: string }
  | { type: "open_note"; path: string }
  | { type: "notify"; body: string }
  /** Inferred by the SDK from pointer state — the host defers live refreshes while a
   *  gesture is in flight so rows never change under a press/drag. Widgets never send
   *  this themselves. */
  | { type: "gesture"; active: boolean };

/** The note's data, projected through its lens. Reactive; the host repushes on change. */
export const rows: Writable<Row[]> = writable([]);

/** True when running standalone (no host parent) — the dev harness / a plain browser tab. */
export const standalone = typeof window !== "undefined" && window.parent === window;

function send(msg: WidgetToHost): void {
  // The host is the parent frame. Origin is "*" here ONLY because the host-side monitor is the
  // real gate; the host must verify the source frame, not trust this. (Red-team item.)
  if (typeof window === "undefined") return;
  const parent = window.parent as Window | null; // null once this frame is detached; lib.dom says never
  if (parent && parent !== window) parent.postMessage(msg, "*");
}

/** Wire up the host channel. Called once by the generated widget entry. */
export function connectHost(): void {
  if (typeof window === "undefined") return;
  window.addEventListener("message", (e: MessageEvent<unknown>) => {
    if (isHostToWidget(e.data)) rows.set(e.data.rows);
  });
  // Gesture inference: while a pointer is down anywhere in the widget, tell the host to
  // hold refreshes — rows must never change under a press. Widgets do nothing.
  window.addEventListener("pointerdown", () => send({ type: "gesture", active: true }), true);
  const end = () => send({ type: "gesture", active: false });
  window.addEventListener("pointerup", end, true);
  window.addEventListener("pointercancel", end, true);
  send({ type: "ready" });
}

// ---- effects out (host validates + performs; here we only propose) ----------

/** Propose a typed row write. The host validates against the lens grammar and the widget's
 *  affirmed `write:` grant, then write-throughs to the note's text on commit. */
export function putRow(row: Row): void {
  send({ type: "put_row", row });
}

/** Propose a freeform-annotation write. Discouraged — prefer putRow. The host may refuse it. */
export function putRaw(text: string): void {
  send({ type: "put_raw", text });
}

export function openNote(path: string): void {
  send({ type: "open_note", path });
}

export function notify(body: string): void {
  send({ type: "notify", body });
}

// ---- standalone dev harness -------------------------------------------------

/** Feed fixture rows when running outside a host (browser tab / test), for fast iteration. */
export function mockRows(data: Row[]): void {
  rows.set(data);
}
