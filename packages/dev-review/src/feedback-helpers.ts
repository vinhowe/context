// Pure/DOM helpers extracted from feedback.svelte.ts to keep DevFeedbackStore concise and testable.
import type { FeedbackPin, ReviewCaptureRect, ReviewImageInput, ReviewTransport } from "./transport.ts";

/** Hide dev-review overlay elements for two animation frames while taking a screenshot. */
export async function captureWithoutOverlays(
  transport: ReviewTransport,
  rect?: ReviewCaptureRect,
): Promise<ReviewImageInput | null> {
  if (typeof transport.captureScreenshot !== "function") return null;
  const overlays = [...document.querySelectorAll<HTMLElement>("[data-dev-overlay]")];
  const prev = overlays.map((el) => el.style.visibility);
  for (const el of overlays) el.style.visibility = "hidden";
  try {
    await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
    return (await transport.captureScreenshot(rect)) ?? null;
  } finally {
    for (const [i, el] of overlays.entries()) el.style.visibility = prev[i] ?? "";
  }
}

/** Format open feedback pins into a markdown prompt list for an AI agent. */
export function formatPinsForAgent(open: readonly FeedbackPin[]): string {
  if (open.length === 0) return "No open UI feedback items.";
  const lines = [`Address these open issues (see \`pnpm issue ready\`):`, ""];
  for (const [i, pin] of open.entries()) {
    const tag = pin.app ? `[${pin.app}] ` : "";
    const loc = pin.svelteLoc ? ` (${pin.svelteLoc})` : "";
    const copy = pin.copyId ? ` [copy: ${pin.copyId}]` : "";
    const target = pin.selector ? ` — target \`${pin.selector}\` ("${pin.text}")` : "";
    lines.push(`${String(i + 1)}. ${tag}${pin.id} **${pin.intent.toUpperCase()}**${loc}${copy}: ${pin.note}${target}`);
  }
  return lines.join("\n");
}
