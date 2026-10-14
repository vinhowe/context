// What the browser reports that isn't a fault (diagnostics leave it out, from the page and from the
// console both): the ResizeObserver saying some size changes go to the next frame. A long log
// measures its rows as they're drawn, and drawing the ones a measurement brings into view can do it.
const NOT_FAULTS = ["ResizeObserver loop completed with undelivered notifications"];

export const notAFault = (message: string): boolean => NOT_FAULTS.some((m) => message.includes(m));
