import { TERMINAL_WRITE_MAX_LENGTH } from "@t3tools/contracts";
import { describe, expect, it } from "vitest";
import { createTerminalInputWriter, type TerminalWriteFraming } from "./terminalInputWriter";

describe("createTerminalInputWriter", () => {
  it("sends small writes immediately without framing", async () => {
    const sent: Array<{ chunk: string; framing: TerminalWriteFraming | undefined }> = [];
    let idleCount = 0;
    const write = createTerminalInputWriter(() => {
      idleCount += 1;
    });
    await write("ls -la\r", (chunk, framing) => {
      sent.push({ chunk, framing });
      return Promise.resolve(true);
    });
    expect(sent).toEqual([{ chunk: "ls -la\r", framing: undefined }]);
    expect(idleCount).toBe(1);
  });

  it("splits large bracketed pastes with start/continue/end phases", async () => {
    const body = "a".repeat(TERMINAL_WRITE_MAX_LENGTH * 2);
    const payload = `\x1b[200~${body}\x1b[201~`;
    const phases: Array<string | undefined> = [];
    const write = createTerminalInputWriter();
    await write(payload, (_chunk, framing) => {
      phases.push(framing?.bracketedPaste);
      return Promise.resolve(true);
    });
    expect(phases).toEqual(["start", "continue", "end"]);
  });

  it("sends bracketed paste abort recovery when a mid-paste chunk fails", async () => {
    const body = "x".repeat(TERMINAL_WRITE_MAX_LENGTH + 100);
    const payload = `\x1b[200~${body}\x1b[201~`;
    const calls: Array<{ chunk: string; framing: TerminalWriteFraming | undefined }> = [];
    const write = createTerminalInputWriter();
    await write(payload, (chunk, framing) => {
      calls.push({ chunk, framing });
      return Promise.resolve(framing?.bracketedPaste !== "end");
    });
    expect(calls.map((c) => c.framing?.bracketedPaste)).toEqual(["start", "end", "abort"]);
    expect(calls.at(-1)?.chunk).toBe("\x1b[201~");
  });
});
