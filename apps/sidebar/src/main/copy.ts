// Copy review (the user, 2026-11-23): the interface's copy is in Comic Relief until the user has
// said it's right or what it should say (⌥-click on it: renderer copyreview.svelte.ts). What they
// said is kept here, in copy.json beside the app's other settings, for Claude to read and put into
// the code by hand; the page shows it at once. Nothing more: it doesn't edit code or know where a
// line of copy lives in it.
import { app, ipcMain } from "electron";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { CopySaid } from "$shared/ipc";
import { writeAtomic } from "./files.js";

const isSaid = (v: unknown): v is CopySaid => {
  if (typeof v !== "object" || v === null) return false;
  const o = v as Record<string, unknown>;
  return typeof o.text === "string" && typeof o.at === "string" && (o.to === undefined || typeof o.to === "string");
};

export function watchCopy(): void {
  const file = join(app.getPath("userData"), "copy.json");
  const said = (): CopySaid[] => {
    try {
      const v: unknown = JSON.parse(readFileSync(file, "utf8"));
      return Array.isArray(v) ? v.filter(isSaid) : [];
    } catch {
      return [];
    }
  };
  ipcMain.handle("copy:load", () => said());
  // The latest about each line wins.
  ipcMain.on("copy:say", (_e, s: unknown) => {
    if (isSaid(s)) writeAtomic(file, JSON.stringify([...said().filter((x) => x.text !== s.text), s], null, 2));
  });
}
