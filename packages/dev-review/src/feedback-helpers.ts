// Pure/DOM helpers extracted from feedback.svelte.ts to keep DevFeedbackStore concise and testable.
import type { Issue } from "@context/issues/core";
import { issueIntent, type ReviewCaptureRect, type ReviewImageInput, type ReviewTransport } from "./transport.ts";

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
export function formatPinsForAgent(open: readonly Issue[]): string {
  if (open.length === 0) return "No open UI feedback items.";
  const lines = [`Address these open issues (see \`pnpm issue ready\`):`, ""];
  for (const [i, pin] of open.entries()) {
    const tag = pin.app ? `[${pin.app}] ` : "";
    const loc = pin.context?.svelteLoc ? ` (${pin.context.svelteLoc})` : "";
    const copy = pin.context?.copyId ? ` [copy: ${pin.context.copyId}]` : "";
    const target = pin.context?.selector ? `, target \`${pin.context.selector}\` ("${pin.context.text ?? ""}")` : "";
    const intent = issueIntent(pin).toUpperCase();
    lines.push(`${String(i + 1)}. ${tag}${pin.id} **${intent}**${loc}${copy}: ${pin.title}${target}`);
  }
  return lines.join("\n");
}
