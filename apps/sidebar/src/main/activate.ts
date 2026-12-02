// macOS Dock / app re-activation policy: clicking the Context icon in the Dock opens or focuses
// the primary Context window rather than leaving focus on the non-activating sidebar strip, without
// clobbering an already-visible Writing or pop-out window.

interface ActivatableWindow {
  isVisible(): boolean;
  isMinimized(): boolean;
}

export interface ActivateTargets {
  context: ActivatableWindow & { show(): void };
  writing: ActivatableWindow & { focus(): void };
  popouts: { hasVisible(): boolean };
  sidebar: { hasKeyboard(): boolean };
}

function shownOnScreen(w: ActivatableWindow): boolean {
  return w.isVisible() && !w.isMinimized();
}

/** Handle macOS `app.on("activate")` (Dock click / re-launch while running). */
export function handleAppActivate(targets: ActivateTargets): void {
  const contextShown = shownOnScreen(targets.context);
  const writingShown = shownOnScreen(targets.writing);
  const popoutShown = targets.popouts.hasVisible();

  if (!writingShown && !popoutShown) {
    targets.context.show();
    return;
  }
  if (!contextShown && !popoutShown) {
    targets.writing.focus();
    return;
  }
  if (targets.sidebar.hasKeyboard()) {
    if (contextShown) targets.context.show();
    else if (writingShown) targets.writing.focus();
  }
}
