import "./app.css";

// Uncaught problems go to the diagnostics log with their stacks (console errors are picked up too).
window.addEventListener("error", (e) =>
  window.sidebar.report({ level: "error", message: e.message, stack: e.error?.stack, where: `${e.filename?.split("/").pop()}:${e.lineno}` }),
);
window.addEventListener("unhandledrejection", (e) => {
  const r = e.reason;
  window.sidebar.report({ level: "error", message: `unhandled rejection: ${r?.message ?? String(r)}`, stack: r?.stack });
});
import { mount } from "svelte";
import App from "./App.svelte";

// shadcn's dark theme keys off a `.dark` class; follow the system appearance.
const dark = window.matchMedia("(prefers-color-scheme: dark)");
const syncTheme = () => document.documentElement.classList.toggle("dark", dark.matches);
syncTheme();
dark.addEventListener("change", syncTheme);

export default mount(App, { target: document.getElementById("app")! });
