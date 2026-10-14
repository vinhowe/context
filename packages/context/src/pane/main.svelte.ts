// One pane of Context's side panel: the sidebar's own parts (Pane.svelte), bare (ui.bare: no Mac
// window to summon or dock, no time lines), on the hub through the panel's stand-in for its window
// onto main (api.ts), held where the pane is for (?hold=): a thread by its name ("reading",
// "scrolling"), or every pin ("pins"). Whatever moves the view (a key, a link, a visit from another
// device), it goes back, so the pane can't be left; all else works as in the sidebar: the log, the
// entry box with vim, stances, # and the rest.
import { mount } from "svelte";
import "./pane.css";
import { titleOf, type Id } from "$shared/model";
import { store } from "$lib/store.svelte";
import { ui } from "$lib/ui.svelte";
import { track } from "$lib/track";
import { view } from "$lib/view.svelte";
import { panelApi } from "./api";
import { keepPages } from "./keep";
import Pane from "./Pane.svelte";

window.sidebar = panelApi;
ui.bare = true;

const dark = window.matchMedia("(prefers-color-scheme: dark)");
const syncTheme = (): void => void document.documentElement.classList.toggle("dark", dark.matches);
syncTheme();
dark.addEventListener("change", syncTheme);

const hold = new URLSearchParams(location.search).get("hold") ?? "scrolling";
const NAMES: Partial<Record<string, string>> = { reading: "Reading", scrolling: "Scrolling", pins: "Pinned" };

/** The thread this pane is held on, by its name (the one most lately active, if names repeat). */
function held(): Id | null {
  const t = store.model.threads().find((e) => titleOf(e).trim().toLowerCase() === hold);
  return t?.id ?? null;
}

$effect.root(() => {
  $effect.pre(() => {
    track(store.rev, view.id, view.over);
    if (hold === "pins") {
      if (view.over !== "pins") view.over = "pins";
      return;
    }
    const id = held();
    if (id && view.id !== id) view.id = id;
    if (view.over) view.over = null;
  });
  // Keys that would take the pane to another thread (Space to go, _ up, ⌥Tab) do nothing: their
  // finder closes as it opens. Every other key works as in the sidebar.
  $effect.pre(() => {
    const o = ui.overlay;
    if (o?.kind === "cycle" || (o?.kind === "switcher" && (o.purpose === "go" || o.purpose === "up"))) {
      ui.overlay = null;
    }
  });
});

if (hold === "scrolling") void keepPages();

const target = document.getElementById("app");
if (target) mount(Pane, { target, props: { name: NAMES[hold] ?? hold, writes: hold === "scrolling" } });
