export interface DiffLine { type: "add" | "del" | "meta" | "ctx"; text: string }

const isBlankContext = (line: DiffLine | undefined) => line?.type === "ctx" && line.text === "";

/** Parse a unified patch into typed lines, dropping file/index headers. */
export function parseDiff(patch: string): DiffLine[] {
  const out: DiffLine[] = [];
  for (const line of patch.split("\n")) {
    if (
      line.startsWith("+++") ||
      line.startsWith("---") ||
      line.startsWith("Index:") ||
      line.startsWith("===")
    ) {
      continue;
    }
    if (line.startsWith("@@")) out.push({ type: "meta", text: line });
    else if (line.startsWith("+")) out.push({ type: "add", text: line.slice(1) });
    else if (line.startsWith("-")) out.push({ type: "del", text: line.slice(1) });
    else out.push({ type: "ctx", text: line.startsWith(" ") ? line.slice(1) : line });
  }
  while (isBlankContext(out[out.length - 1])) out.pop();
  return out;
}
