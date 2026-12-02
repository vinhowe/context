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
import { mount } from "svelte";
import { watchStalls } from "./lib/stalls";

watchStalls();

const target = document.getElementById("app");
if (!target) throw new Error("index.html has no #app");
// Dedicated windows share index.html via hash (#write, #agents), code-split so each window only
// parses and evaluates its own app and dependencies.
const loadPage = () =>
  location.hash === "#write"
    ? import("./lib/writing/WritingApp.svelte")
    : location.hash === "#agents"
      ? import("./lib/AgentsWindowApp.svelte")
      : location.hash === "#browser-overlay"
        ? import("./lib/browser/overlay/BrowserOverlayApp.svelte")
        : import("./App.svelte");

const { default: Page } = await loadPage();
export default mount(Page, { target });
