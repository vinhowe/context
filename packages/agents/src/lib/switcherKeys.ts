// Global shortcut listener for Agents switchers (Cmd+K / Ctrl+K and Ctrl+Tab / Ctrl+Shift+Tab).
import { nav } from "../keys/nav.svelte";
import { mruStore } from "./mru.svelte";
import type { SwitchTarget } from "./switcher";

const TEXT_INPUT_SELECTOR = '.cm-editor, input, textarea, select, [contenteditable="true"]';

export interface SwitcherKeyOptions {
  readonly getMruTargets: () => readonly SwitchTarget[];
  readonly onCommitMru: (target: SwitchTarget) => void;
}

function isMacPlatform(): boolean {
  return typeof navigator !== "undefined" && /Mac|iPhone|iPad/i.test(navigator.userAgent);
}

function inTextInput(target: EventTarget | null): boolean {
  return typeof Element !== "undefined" && target instanceof Element && target.closest(TEXT_INPUT_SELECTOR) !== null;
}

export function isQuickSwitchTrigger(event: KeyboardEvent, mac: boolean, modalOpen: boolean): boolean {
  if (event.altKey || event.shiftKey || event.key.toLowerCase() !== "k") return false;
  if (event.metaKey && !event.ctrlKey) return true;
  if (!event.ctrlKey || event.metaKey) return false;
  if (modalOpen) return false;
  return !mac || !inTextInput(event.target);
}

function isMruStepTrigger(event: KeyboardEvent): boolean {
  return event.ctrlKey && !event.metaKey && !event.altKey && event.key === "Tab";
}

const MRU_PLAIN_DELTA: Readonly<Record<string, 1 | -1>> = {
  ArrowDown: 1,
  j: 1,
  ArrowUp: -1,
  k: -1,
};

const MRU_CTRL_DELTA: Readonly<Record<string, 1 | -1>> = {
  n: 1,
  p: -1,
};

function mruNavDelta(event: KeyboardEvent): 1 | -1 | 0 {
  if (event.key === "Tab" && !event.metaKey && !event.altKey) return event.shiftKey ? -1 : 1;
  if (event.ctrlKey) return MRU_CTRL_DELTA[event.key.toLowerCase()] ?? 0;
  return MRU_PLAIN_DELTA[event.key] ?? 0;
}

function handleActiveMruKey(event: KeyboardEvent, opts: SwitcherKeyOptions): boolean {
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    mruStore.close();
    nav.leaveEditor();
    return true;
  }
  if (event.key === "Enter" && !event.repeat) {
    event.preventDefault();
    event.stopPropagation();
    const chosen = mruStore.commitMru();
    if (chosen) opts.onCommitMru(chosen);
    nav.leaveEditor();
    return true;
  }
  const delta = mruNavDelta(event);
  if (delta !== 0) {
    event.preventDefault();
    event.stopPropagation();
    mruStore.stepMru(opts.getMruTargets(), delta);
    return true;
  }
  return false;
}

export function startSwitcherKeys(opts: SwitcherKeyOptions): () => void {
  const mac = isMacPlatform();

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.isComposing || document.querySelector("[data-dev-shield]") !== null) return;
    if (isMruStepTrigger(event)) {
      event.preventDefault();
      event.stopPropagation();
      mruStore.stepMru(opts.getMruTargets(), event.shiftKey ? -1 : 1);
      return;
    }
    const modalOpen = nav.picker !== null || mruStore.mode !== "closed";
    if (!event.repeat && isQuickSwitchTrigger(event, mac, modalOpen)) {
      event.preventDefault();
      event.stopPropagation();
      const wasOpen = mruStore.mode === "quick";
      mruStore.toggleQuick();
      if (wasOpen) nav.leaveEditor();
      return;
    }
    if (mruStore.mode === "mru") handleActiveMruKey(event, opts);
  };

  const onKeyUp = (event: KeyboardEvent) => {
    if (mruStore.mode !== "mru" || event.key !== "Control") return;
    event.preventDefault();
    event.stopPropagation();
    const chosen = mruStore.commitMru();
    if (chosen) opts.onCommitMru(chosen);
    nav.leaveEditor();
  };

  const onBlur = () => {
    if (mruStore.mode === "mru") mruStore.close();
  };

  window.addEventListener("keydown", onKeyDown, true);
  window.addEventListener("keyup", onKeyUp, true);
  window.addEventListener("blur", onBlur);
  return () => {
    window.removeEventListener("keydown", onKeyDown, true);
    window.removeEventListener("keyup", onKeyUp, true);
    window.removeEventListener("blur", onBlur);
  };
}
