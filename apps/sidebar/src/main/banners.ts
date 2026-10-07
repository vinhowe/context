// Notification banners: macOS draws them over the top of the screen's edge, where the sidebar
// docks, and above it. While you aren't using the sidebar its top moves down below any banner over
// it, so a banner never covers it (native/banners.m reports where they are); while you are, it
// stays where it is, so nothing jumps under your typing.
import type { Rectangle } from "electron";

/** Room left between a banner and the sidebar's top. */
const GAP = 8;

const overlaps = (a: Rectangle, b: Rectangle): boolean =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/** Where the sidebar goes: its strip, with its top moved below any banner over it. */
export function clearOfBanners(strip: Rectangle, banners: readonly Rectangle[]): Rectangle {
  const top = Math.max(strip.y, ...banners.filter((b) => overlaps(b, strip)).map((b) => b.y + b.height + GAP));
  return top === strip.y ? strip : { ...strip, y: top, height: strip.height - (top - strip.y) };
}
