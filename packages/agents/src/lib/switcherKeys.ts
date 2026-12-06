// Global shortcut listener for Agents switchers (Cmd+T / Ctrl+T Arc-style Command Bar and Ctrl+Tab / Ctrl+Shift+Tab).
import { isEditingTarget } from "@context/ui/keys";
import { nav } from "../keys/nav.svelte";
import { mruStore } from "./mru.svelte";
import { describeMruPending, EMPTY_MRU_STATE, stepMruKey, type MruKeyState } from "./mruVim";
import type { SwitchTarget } from "./switcher";

const EDITOR_POPUP_SELECTOR = "[data-issue-ref-picker], [data-app-mention-picker], [data-attachment-cite-picker]";

export interface SwitcherKeyOptions {
  readonly getMruTargets: () => readonly SwitchTarget[];
  readonly onCommitMru: (target: SwitchTarget) => void;
  readonly onMruStep?: ((delta: -1 | 1) => boolean) | undefined;
}

function isMacPlatform(): boolean {
  return typeof navigator !== "undefined" && /Mac|iPhone|iPad/i.test(navigator.userAgent);
}

export function isQuickSwitchTrigger(event: KeyboardEvent, mac: boolean, modalOpen: boolean): boolean {
  if (event.altKey || event.shiftKey || event.key.toLowerCase() !== "t") return false;
  if (event.metaKey && !event.ctrlKey) return true;
  if (!event.ctrlKey || event.metaKey) return false;
  if (modalOpen) return false;
  return !mac || !isEditingTarget(event.target);
}

function isMruStepTrigger(event: KeyboardEvent): boolean {
  return event.ctrlKey && !event.metaKey && !event.altKey && event.key === "Tab";
}

function applyMruKey(event: KeyboardEvent, state: MruKeyState, opts: SwitcherKeyOptions): MruKeyState {
  const outcome = stepMruKey(state, event);
  if (outcome.kind === "pass") return state;
  event.preventDefault();
  event.stopPropagation();
  if (outcome.kind === "cancel") {
    mruStore.close();
    nav.leaveEditor();
    return EMPTY_MRU_STATE;
  }
  if (outcome.kind === "commit") {
    const chosen = mruStore.commitMru();
    if (chosen) opts.onCommitMru(chosen);
    nav.leaveEditor();
    return EMPTY_MRU_STATE;
  }
  if (outcome.kind === "move") mruStore.moveMru(outcome.delta, outcome.wrap);
  else if (outcome.kind === "jump") mruStore.jumpMru(outcome.target);
  mruStore.setMruPending(describeMruPending(outcome.state));
  return outcome.state;
}

function isModalOrPopupOpen(): boolean {
  return nav.picker !== null || mruStore.mode !== "closed" || document.querySelector(EDITOR_POPUP_SELECTOR) !== null;
}

function stepMruOrOverride(opts: SwitcherKeyOptions, delta: -1 | 1): void {
  if (opts.onMruStep?.(delta)) {
    mruStore.close();
    return;
  }
  mruStore.stepMru(opts.getMruTargets(), delta);
}

export function startSwitcherKeys(opts: SwitcherKeyOptions): () => void {
  const mac = isMacPlatform();
  let mruKeyState: MruKeyState = EMPTY_MRU_STATE;

  const resetMruState = () => {
    mruKeyState = EMPTY_MRU_STATE;
    mruStore.setMruPending("");
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.isComposing || document.querySelector("[data-dev-shield]") !== null) return;
    if (isMruStepTrigger(event)) {
      event.preventDefault();
      event.stopPropagation();
      resetMruState();
      stepMruOrOverride(opts, event.shiftKey ? -1 : 1);
      return;
    }
    const modalOpen = isModalOrPopupOpen();
    if (!event.repeat && isQuickSwitchTrigger(event, mac, modalOpen)) {
      event.preventDefault();
      event.stopPropagation();
      resetMruState();
      const wasOpen = mruStore.mode === "quick";
      mruStore.toggleQuick();
      if (wasOpen) nav.leaveEditor();
      return;
    }
    if (mruStore.mode === "mru") mruKeyState = applyMruKey(event, mruKeyState, opts);
  };

  const onKeyUp = (event: KeyboardEvent) => {
    if (mruStore.mode !== "mru" || event.key !== "Control") return;
    event.preventDefault();
    event.stopPropagation();
    resetMruState();
    const chosen = mruStore.commitMru();
    if (chosen) opts.onCommitMru(chosen);
    nav.leaveEditor();
  };

  const onBlur = () => {
    if (mruStore.mode === "mru") {
      resetMruState();
      mruStore.close();
    }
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
