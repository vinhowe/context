import "./app.css";
import { notAFault } from "$shared/notfaults";

// What a thrown value says about itself, as plain strings (only those cross to main).
function stackOf(err: unknown): string | undefined {
  const stack: unknown = (err as { stack?: unknown } | null | undefined)?.stack;
  return typeof stack === "string" ? stack : undefined;
}
function messageOf(err: unknown): string {
  const message: unknown = (err as { message?: unknown } | null | undefined)?.message;
  return typeof message === "string" ? message : String(err);
}

// Uncaught problems go to the diagnostics log with their stacks (console errors are picked up too).
window.addEventListener("error", (e) => {
  if (notAFault(e.message)) return;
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
import { mount, type Component } from "svelte";
import App from "./App.svelte";
import WritingApp from "./lib/writing/WritingApp.svelte";
import CohereSpread from "./lib/cohere/CohereSpread.svelte";
import { watchStalls } from "./lib/stalls";

// shadcn's dark theme keys off a `.dark` class; follow the system appearance.
const dark = window.matchMedia("(prefers-color-scheme: dark)");
const syncTheme = () => document.documentElement.classList.toggle("dark", dark.matches);
syncTheme();
dark.addEventListener("change", syncTheme);

watchStalls();

const target = document.getElementById("app");
if (!target) throw new Error("index.html has no #app");
// The writing window (main/writing.ts) is the same page at #write; the cohere cards' table
// (main/cohere.ts) at #cohere-spread.
const PAGES: Record<string, Component | undefined> = {
  "#write": WritingApp,
  "#cohere-spread": CohereSpread,
};
const page = PAGES[location.hash] ?? App;
export default mount(page, { target });
