// Wires a mounted GhosttySurface to T3's client-runtime terminal attach stream,
// session lifecycle driver, chunked input writer, and live light/dark theme observer.
import {
  EMPTY_TERMINAL_BUFFER_STATE,
  INITIAL_TERMINAL_OUTPUT_CURSOR,
  readTerminalOutputUpdate,
  type TerminalBufferState,
  type TerminalOutputCursor,
} from "@t3tools/client-runtime/state/terminal";
import type { EnvironmentId, TerminalAttachInput, ThreadId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";

import { registry } from "../atoms.svelte";
import { createTerminalSessionController, defaultTerminalCwd, terminalAtoms, writeTerminalInput } from "../t3Terminal";
import { GhosttySurface } from "./ghosttySurface";
import { terminalInputWriter } from "./terminalInputWriter";
import { readTerminalThemeFromDom } from "./terminalTheme";

export interface MountTerminalAttachmentOptions {
  readonly element: HTMLElement;
  readonly environmentId: string;
  readonly threadId: string;
  readonly terminalId: string;
  readonly cwd?: string | undefined;
  readonly worktreePath?: string | null | undefined;
  readonly autoFocus: boolean;
  readonly onClear: () => void;
  readonly onOpenUrl?: ((url: string) => void) | undefined;
  readonly onStatusChange: (status: TerminalBufferState["status"], error: string | null) => void;
  readonly onScrollStateChange: (atBottom: boolean) => void;
}

export interface MountedTerminalAttachment {
  readonly surface: GhosttySurface;
  readonly dispose: () => void;
}

interface PtyWriteState {
  pid: number | null;
  supportsConditionalWrites: boolean;
}

function createPtySender(envId: EnvironmentId, threadId: ThreadId, terminalId: string, writeState: PtyWriteState) {
  const writer = terminalInputWriter(`${envId}:${threadId}:${terminalId}`);
  return (data: string, opts?: { readonly binary?: boolean; readonly reply?: boolean }): void => {
    if (opts?.binary || opts?.reply) {
      void writeTerminalInput(envId, {
        threadId,
        terminalId,
        data,
        ...(opts.binary ? { binary: true } : {}),
        ...(opts.reply ? { reply: true } : {}),
      });
      return;
    }
    const expectedPid = writeState.supportsConditionalWrites && writeState.pid !== null ? writeState.pid : undefined;
    void writer(data, (chunk, framing) =>
      writeTerminalInput(envId, {
        threadId,
        terminalId,
        data: chunk,
        ...framing,
        ...(expectedPid !== undefined ? { expectedPid } : {}),
      }),
    );
  };
}

function syncAttachSnapshot(
  surface: GhosttySurface,
  buffer: TerminalBufferState,
  state: { cursor: TerminalOutputCursor; lastError: string | null; lastGridKey: string },
): void {
  if (buffer.grid) {
    const gridKey = `${buffer.grid.cols}x${buffer.grid.rows}`;
    if (gridKey !== state.lastGridKey) {
      state.lastGridKey = gridKey;
      surface.setSharedGrid(buffer.grid);
    }
  }
  if (buffer.version > 0) {
    const update = readTerminalOutputUpdate(buffer.output, state.cursor);
    state.cursor = update.cursor;
    if (update.type === "reset") surface.resetAndWrite(update.data);
    else if (update.type === "append") surface.write(update.data);
  }
  if (buffer.error && buffer.error !== state.lastError) {
    state.lastError = buffer.error;
    surface.write(`\r\n[terminal] ${buffer.error}\r\n`);
  }
}

export function mountTerminalAttachment(opts: MountTerminalAttachmentOptions): MountedTerminalAttachment {
  const envId = opts.environmentId as EnvironmentId;
  const tid = opts.threadId as ThreadId;
  const trimmedCwd = opts.cwd?.trim();
  const resolvedCwd = trimmedCwd && trimmedCwd.length > 0 ? trimmedCwd : defaultTerminalCwd(envId, tid);
  const attachInput: TerminalAttachInput = {
    threadId: tid,
    terminalId: opts.terminalId,
    cwd: resolvedCwd,
    ...(opts.worktreePath ? { worktreePath: opts.worktreePath } : {}),
    cols: 120,
    rows: 30,
  };
  const writeState: PtyWriteState = { pid: null, supportsConditionalWrites: false };
  const sendPty = createPtySender(envId, tid, opts.terminalId, writeState);
  const session = createTerminalSessionController({
    target: { environmentId: envId, threadId: tid, terminalId: opts.terminalId },
    gridSize: { cols: 120, rows: 30 },
    canOperate: () => true,
    onExit: () => opts.onStatusChange("exited", null),
  });
  const surface = new GhosttySurface({
    container: opts.element,
    onData: (data, dataOpts) => sendPty(data, dataOpts),
    onReply: (reply) => sendPty(reply, { reply: true }),
    onResize: (cols, rows) => session.reportGridSize({ cols, rows }),
    onClear: opts.onClear,
    onOpenUrl: opts.onOpenUrl,
    onScrollStateChange: opts.onScrollStateChange,
  });

  const syncState = { cursor: INITIAL_TERMINAL_OUTPUT_CURSOR, lastError: null as string | null, lastGridKey: "" };
  const attachAtom = terminalAtoms.attach({ environmentId: envId, input: attachInput });
  const unmountDriver = registry.mount(session.driver({ kind: "attached", input: attachInput }));
  const unsubAttach = registry.subscribe(
    attachAtom,
    (result) => {
      const buffer = AsyncResult.getOrElse(result, () => EMPTY_TERMINAL_BUFFER_STATE);
      writeState.pid = buffer.pid;
      writeState.supportsConditionalWrites = buffer.supportsConditionalWrites;
      opts.onStatusChange(result._tag === "Failure" ? "error" : buffer.status, buffer.error);
      syncAttachSnapshot(surface, buffer, syncState);
    },
    { immediate: true },
  );

  const themeObserver = new MutationObserver(() => surface.setTheme(readTerminalThemeFromDom(opts.element)));
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style"] });
  surface.fit();
  if (opts.autoFocus) surface.focus();

  return {
    surface,
    dispose: () => {
      themeObserver.disconnect();
      unsubAttach();
      unmountDriver();
      surface.dispose();
    },
  };
}
