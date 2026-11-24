// Asking about a challenge: the reminders due on this device, as the renderer works them out
// (lib/remind.ts), each a notification, once: its line, and what you predicted (not a private
// one's words). A reply there is the answer for the day it asked on (said back to the renderer,
// which writes it, as the answer line does); a click opens the sidebar at it, its answer line open.
// One the renderer no longer lists (answered or changed, wherever) goes.
import { ipcMain, Notification } from "electron";
import type { RemindUp } from "$shared/ipc";
import type { Id } from "$shared/model";

const isUp = (v: unknown): v is RemindUp =>
  typeof v === "object" &&
  v !== null &&
  ["key", "entry", "day", "title", "body"].every((k) => typeof (v as Record<string, unknown>)[k] === "string");

export function watchReminders(
  open: (entry: Id) => void,
  said: (reply: { entry: Id; day: string; words: string }) => void,
): void {
  if (!Notification.isSupported()) return;
  /** Each asked once this run; the notifications up now. */
  const asked = new Set<string>();
  const up = new Map<string, Notification>();
  const ask = (r: RemindUp): void => {
    const n = new Notification({ title: r.title, body: r.body, hasReply: true, replyPlaceholder: "How it went" });
    up.set(r.key, n);
    n.on("reply", (_e, words) => {
      if (words.trim()) said({ entry: r.entry, day: r.day, words: words.trim() });
    });
    n.on("click", () => {
      open(r.entry);
    });
    n.on("close", () => up.delete(r.key));
    n.show();
  };
  ipcMain.on("remind:up", (_e, ups: unknown) => {
    const now = Array.isArray(ups) ? ups.filter(isUp) : [];
    const keys = new Set(now.map((r) => r.key));
    for (const [key, n] of up) if (!keys.has(key)) n.close();
    for (const r of now) {
      if (asked.has(r.key)) continue;
      asked.add(r.key);
      ask(r);
    }
  });
}
