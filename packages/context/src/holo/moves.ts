// How the cards move when a choice is made (the user's): the one picked goes off the table on its
// own side, level, neither up nor down; the other falls back away from us, fading; and the next
// pair comes forward out of that distance. Not at all with the system's reduced motion.

const still = (): boolean => matchMedia("(prefers-reduced-motion: reduce)").matches;
const settled = (a: Animation): Promise<void> =>
  a.finished.then(
    () => undefined,
    () => undefined,
  );
const FAR = "perspective(900px) translateZ(-1400px)";
const NEAR = "perspective(900px) translateZ(0)";

/** Off the table on its own side: `side` -1 to the left, 1 to the right. */
export function offTheSide(el: HTMLElement, side: number): Promise<void> {
  if (still()) return Promise.resolve();
  const away = `translateX(${String(side * 900)}px)`;
  return settled(
    el.animate([{ transform: "none" }, { transform: away }], {
      duration: 420,
      easing: "cubic-bezier(.5,0,.8,.3)",
      fill: "forwards",
    }),
  );
}

/** Back away from us into the distance, fading. */
export function fallBack(el: HTMLElement): Promise<void> {
  if (still()) return Promise.resolve();
  const frames = [
    { transform: NEAR, opacity: 1 },
    { transform: FAR, opacity: 0 },
  ];
  return settled(el.animate(frames, { duration: 520, easing: "cubic-bezier(.2,.6,.3,1)", fill: "forwards" }));
}

/** Forward out of the distance into its place (the next pair), the second a beat after the first. */
export function comeForward(el: HTMLElement, order: number): void {
  for (const a of el.getAnimations()) a.cancel();
  if (still()) return;
  const frames = [
    { transform: FAR, opacity: 0 },
    { transform: NEAR, opacity: 1 },
  ];
  el.animate(frames, { duration: 460, delay: order * 90, easing: "cubic-bezier(.2,.75,.25,1)", fill: "backwards" });
}
