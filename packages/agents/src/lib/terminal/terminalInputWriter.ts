// Orders writes for one terminal into 64 KiB chunks that fit `terminal.write`,
// keeping large pastes serialized with bracketed-paste framing and abort recovery.
import { chunkTerminalWrite, terminalWritePhase, type TerminalWriteInput } from "@t3tools/contracts";

export type TerminalWriteFraming = Pick<TerminalWriteInput, "bracketedPaste" | "plainWrite">;

export type SendTerminalChunk = (chunk: string, framing?: TerminalWriteFraming) => Promise<boolean | "not-dispatched">;

export type RecoverTerminalWrite = (bracketed: boolean) => Promise<boolean>;

interface SendChunksParams {
  readonly data: string;
  readonly chunks: readonly string[];
  readonly send: SendTerminalChunk;
  readonly recover: RecoverTerminalWrite;
}

const BRACKET_START = "\x1b[200~";
const BRACKET_END = "\x1b[201~";

function defaultRecover(send: SendTerminalChunk): RecoverTerminalWrite {
  return async (bracketed) => {
    const result = bracketed
      ? await send(BRACKET_END, { bracketedPaste: "abort" })
      : await send("", { plainWrite: "abort" });
    return result === true;
  };
}

function framingForChunk(index: number, count: number, bracketed: boolean): TerminalWriteFraming | undefined {
  const phase = terminalWritePhase(index, count);
  if (!phase) return undefined;
  return bracketed ? { bracketedPaste: phase } : { plainWrite: phase };
}

async function dispatchChunkSequence(params: SendChunksParams): Promise<{ opened: boolean; bracketed: boolean }> {
  const { data, chunks, send } = params;
  const split = chunks.length > 1;
  const bracketed = split && data.startsWith(BRACKET_START) && data.endsWith(BRACKET_END);
  let opened = false;
  for (const [index, chunk] of chunks.entries()) {
    const result = await send(chunk, framingForChunk(index, chunks.length, bracketed));
    if (result !== true) {
      if (result !== "not-dispatched") opened = split;
      return { opened, bracketed };
    }
    opened = split;
  }
  return { opened: false, bracketed };
}

export function createTerminalInputWriter(onIdle: () => void = () => undefined) {
  let pending: Promise<void> | null = null;
  const immediate = new Set<Promise<void>>();
  let closeInterruptedPaste: (() => Promise<boolean>) | null = null;

  const closePaste = async (): Promise<boolean> => {
    if (closeInterruptedPaste === null) return true;
    if (!(await closeInterruptedPaste())) return false;
    closeInterruptedPaste = null;
    return true;
  };

  const checkIdle = (): void => {
    if (pending === null && immediate.size === 0 && closeInterruptedPaste === null) onIdle();
  };

  const sendChunks = async (params: SendChunksParams): Promise<void> => {
    if (closeInterruptedPaste !== null && !(await closePaste())) return;
    const { opened, bracketed } = await dispatchChunkSequence(params);
    if (!opened) return;
    if (bracketed) {
      closeInterruptedPaste = () => params.recover(true);
      await closePaste();
    } else {
      await params.recover(false);
    }
  };

  return (
    data: string,
    send: SendTerminalChunk,
    recover: RecoverTerminalWrite = defaultRecover(send),
  ): Promise<void> => {
    const chunks = chunkTerminalWrite(data);
    const run = (): Promise<void> => sendChunks({ data, chunks, send, recover });
    if (pending === null && closeInterruptedPaste === null && chunks.length === 1) {
      const current = run();
      immediate.add(current);
      void current.finally(() => {
        immediate.delete(current);
        checkIdle();
      });
      return current;
    }
    const previous = pending ?? (immediate.size > 0 ? Promise.allSettled(immediate) : null);
    const current = previous === null ? run() : previous.then(run, run);
    pending = current;
    void current.finally(() => {
      if (pending === current) pending = null;
      checkIdle();
    });
    return current;
  };
}

const writers = new Map<string, ReturnType<typeof createTerminalInputWriter>>();

/** Retain write ordering and bracketed-paste recovery across pane remounts. */
export function terminalInputWriter(key: string): ReturnType<typeof createTerminalInputWriter> {
  const existing = writers.get(key);
  if (existing) return existing;
  const writer = createTerminalInputWriter(() => {
    if (writers.get(key) === writer) writers.delete(key);
  });
  writers.set(key, writer);
  return writer;
}
