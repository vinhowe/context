// Time tracking is off for now (the user, 2026-11-23: "for now just wholesale disable the
// bottom-of-screen time tracking facility and really any time tracking"): no focus tracking (the
// header's timer, T, t; turned off if it was on), no tasks (the pedals and right ⌥, their box, the
// bubbles along the bottom of the screen and the room kept for them, the window history), and no
// tasks among the day's log. What was recorded stays in the log; nothing new is. With focus
// tracking off, being in a thread isn't recorded either: looking around moves the view, and ⌥Tab
// and - follow what you looked at on this device (viewed.svelte.ts).

/** Is time tracking on? (Not for now.) */
export const timeTracking = (): boolean => false;
