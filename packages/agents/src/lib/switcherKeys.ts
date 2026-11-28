// Global shortcut listener for Agents switchers (Cmd+K / Ctrl+K).
import { nav } from "../keys/nav.svelte";
import { mruStore } from "./mru.svelte";

const TEXT_INPUT_SELECTOR = '.cm-editor, input, textarea, select, [contenteditable="true"]';

function isMacPlatform(): boolean {
  return typeof navigator !== "undefined" && /Mac|iPhone|iPad/i.test(navigator.userAgent);
}

function inTextInput(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(TEXT_INPUT_SELECTOR) !== null;
}

function isQuickSwitchTrigger(event: KeyboardEvent, mac: boolean): boolean {
  if (event.altKey || event.shiftKey || event.key.toLowerCase() !== "k") return false;
  if (event.metaKey && !event.ctrlKey) return true;
  if (!event.ctrlKey || event.metaKey) return false;
  if (nav.picker !== null) return false;
  return !mac || !inTextInput(event.target);
}

export function startSwitcherKeys(): () => void {
  const mac = isMacPlatform();

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.isComposing || event.repeat) return;
    if (document.querySelector("[data-dev-shield]") !== null) return;
    if (isQuickSwitchTrigger(event, mac)) {
      event.preventDefault();
      event.stopPropagation();
      const wasOpen = mruStore.mode === "quick";
      mruStore.toggleQuick();
      if (wasOpen) nav.leaveEditor();
    }
  };

  window.addEventListener("keydown", onKeyDown, true);
  return () => {
    window.removeEventListener("keydown", onKeyDown, true);
  };
}
