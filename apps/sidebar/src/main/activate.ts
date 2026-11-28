// macOS Dock / app re-activation policy: clicking the Context icon in the Dock opens or focuses
// the Agents/Issues window rather than leaving focus on the non-activating sidebar strip, without
// clobbering an already-visible Writing or pop-out companion window.

interface ActivatableWindow {
  isVisible(): boolean;
  isMinimized(): boolean;
}

export interface ActivateTargets {
  agents: ActivatableWindow & { show(): void };
  writing: ActivatableWindow & { focus(): void };
  popouts: { hasVisible(): boolean };
  sidebar: { hasKeyboard(): boolean };
}

function shownOnScreen(w: ActivatableWindow): boolean {
  return w.isVisible() && !w.isMinimized();
}

/** Handle macOS `app.on("activate")` (Dock click / re-launch while running). */
export function handleAppActivate(targets: ActivateTargets): void {
  const agentsShown = shownOnScreen(targets.agents);
  const writingShown = shownOnScreen(targets.writing);
  const popoutShown = targets.popouts.hasVisible();

  if (!writingShown && !popoutShown) {
    targets.agents.show();
    return;
  }
  if (!agentsShown && !popoutShown) {
    targets.writing.focus();
    return;
  }
  if (targets.sidebar.hasKeyboard()) {
    if (agentsShown) targets.agents.show();
    else if (writingShown) targets.writing.focus();
  }
}
