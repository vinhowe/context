import "./app.css";

// What a thrown value says about itself, as plain strings (only those cross to main).
function stackOf(err: unknown): string | undefined {
  const stack: unknown = (err as { stack?: unknown } | null | undefined)?.stack;
  return typeof stack === "string" ? stack : undefined;
}
function messageOf(err: unknown): string {
  const message: unknown = (err as { message?: unknown } | null | undefined)?.message;
  return typeof message === "string" ? message : String(err);
}

/** Not a fault: the browser saying some size changes go to the next frame. A long log measures
 *  its rows as they're drawn, and drawing the ones a measurement brings into view can do this. */
const RESIZE_LOOP = "ResizeObserver loop completed with undelivered notifications.";

// Uncaught problems go to the diagnostics log with their stacks (console errors are picked up too).
window.addEventListener("error", (e) => {
  if (e.message === RESIZE_LOOP) return;
  window.sidebar.report({
    level: "error",
    message: e.message,
    stack: stackOf(e.error),
    where: `${e.filename.split("/").pop() ?? ""}:${e.lineno}`,
  });
});
window.addEventListener("unhandledrejection", (e) => {
  window.sidebar.report({
    level: "error",
    message: `unhandled rejection: ${messageOf(e.reason)}`,
    stack: stackOf(e.reason),
  });
});
import { mount } from "svelte";
import App from "./App.svelte";
import WritingApp from "./lib/writing/WritingApp.svelte";
import { watchStalls } from "./lib/stalls";

// shadcn's dark theme keys off a `.dark` class; follow the system appearance.
const dark = window.matchMedia("(prefers-color-scheme: dark)");
const syncTheme = () => document.documentElement.classList.toggle("dark", dark.matches);
syncTheme();
dark.addEventListener("change", syncTheme);

watchStalls();

const target = document.getElementById("app");
if (!target) throw new Error("index.html has no #app");
// A writing window (main/writing.ts) is the same page at #write=<entry>.
const writing = /^#write=(.+)$/.exec(location.hash)?.[1];
export default writing
  ? mount(WritingApp, { target, props: { entry: decodeURIComponent(writing) } })
  : mount(App, { target });
