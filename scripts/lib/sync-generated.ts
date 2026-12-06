// Shared read-compare-write / --check CLI helper for deterministic codegen scripts.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

export interface GeneratedFile {
  readonly relPath: string;
  readonly content: string;
}

export function syncGeneratedFiles(root: string, files: readonly GeneratedFile[], checkOnly: boolean): string[] {
  const drifted: string[] = [];
  for (const file of files) {
    const abs = resolve(root, file.relPath);
    const existing = existsSync(abs) ? readFileSync(abs, "utf8") : null;
    if (existing === file.content) continue;
    drifted.push(file.relPath);
    if (!checkOnly) {
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, file.content, "utf8");
    }
  }
  return drifted;
}

export function runGeneratedCli(opts: {
  readonly root: string;
  readonly files: readonly GeneratedFile[];
  readonly checkOnly: boolean;
  readonly label: string;
  readonly runCmd: string;
}): number {
  const drifted = syncGeneratedFiles(opts.root, opts.files, opts.checkOnly);
  if (opts.checkOnly && drifted.length > 0) {
    console.error(`${opts.label} out of sync (${drifted.length}):\n  ${drifted.join("\n  ")}\nRun: ${opts.runCmd}`);
    return 1;
  }
  if (!opts.checkOnly) {
    console.log(
      drifted.length === 0 ? `${opts.label} already up to date.` : `Updated ${drifted.length} ${opts.label} file(s).`,
    );
  }
  return 0;
}
