import type { FigJamNode, FigJamTextSegment } from "./types.ts";

function applyInlineMarks(core: string, seg: FigJamTextSegment): string {
  let out = seg.strikethrough ? `~~${core}~~` : core;
  const hasLink = Boolean(seg.hyperlink && /^https?:\/\//i.test(seg.hyperlink));
  if (!hasLink && (seg.fontWeight ?? 400) >= 600) out = `**${out}**`;
  if (!hasLink && seg.italic) out = `*${out}*`;
  return hasLink && seg.hyperlink ? `[${out}](${seg.hyperlink})` : out;
}

function formatInlineSegment(seg: FigJamTextSegment): string {
  const raw = seg.text;
  if (!raw) return "";
  const lead = raw.match(/^\s*/)?.[0] ?? "";
  const trail = raw.match(/\s*$/)?.[0] ?? "";
  const core = raw.slice(lead.length, raw.length - trail.length);
  return core ? `${lead}${applyInlineMarks(core, seg)}${trail}` : raw;
}

interface LineBucket {
  text: string;
  maxFontSize: number;
  listType: "NONE" | "ORDERED" | "UNORDERED";
}

function appendChunk(bucket: LineBucket, seg: FigJamTextSegment, chunk: string): void {
  if (!chunk) return;
  bucket.text += formatInlineSegment({ ...seg, text: chunk });
  bucket.maxFontSize = Math.max(bucket.maxFontSize, seg.fontSize ?? 16);
  if (bucket.listType === "NONE" && seg.listType && seg.listType !== "NONE") {
    bucket.listType = seg.listType;
  }
}

function splitSegmentsIntoLines(segments: FigJamTextSegment[]): LineBucket[] {
  const lines: LineBucket[] = [];
  let cur: LineBucket = { text: "", maxFontSize: 0, listType: "NONE" };
  for (const seg of segments) {
    const parts = seg.text.split("\n");
    for (let i = 0; i < parts.length; i++) {
      appendChunk(cur, seg, parts[i] ?? "");
      if (i < parts.length - 1) {
        lines.push(cur);
        cur = { text: "", maxFontSize: 0, listType: "NONE" };
      }
    }
  }
  if (cur.text.length > 0 || lines.length === 0) lines.push(cur);
  return lines;
}

function computeBodyFontSize(segments: FigJamTextSegment[], fallback: number): number {
  const weights = new Map<number, number>();
  for (const seg of segments) {
    const sz = Math.round(seg.fontSize ?? fallback);
    const len = seg.text.trim().length;
    if (sz > 0 && len > 0) weights.set(sz, (weights.get(sz) ?? 0) + len);
  }
  let bestSize = fallback;
  let bestWeight = -1;
  for (const [sz, w] of weights) {
    if (w > bestWeight || (w === bestWeight && sz < bestSize)) {
      bestWeight = w;
      bestSize = sz;
    }
  }
  return Math.max(8, Math.min(2048, bestSize));
}

function headingPrefixForRatio(ratio: number): string {
  if (ratio >= 1.65) return "# ";
  if (ratio >= 1.32) return "## ";
  if (ratio >= 1.15) return "### ";
  return "";
}

/**
 * Convert a FigJam `TEXT` / `STICKY` / `SHAPE_WITH_TEXT` node into Canvas Markdown + base font size.
 * Mixed-font-size text blocks automatically map larger lines to Markdown `#`/`##`/`###` headings.
 */
export function convertRichTextToMarkdown(node: FigJamNode): { markdown: string; baseFontSize: number } {
  const fallbackSize = Math.max(8, Math.min(2048, node.fontSize ?? 16));
  const segments = node.textSegments;
  if (!segments || segments.length === 0) {
    return { markdown: (node.characters ?? "").trimEnd(), baseFontSize: fallbackSize };
  }

  const baseFontSize = computeBodyFontSize(segments, fallbackSize);
  const distinctSizes = new Set(
    segments.filter((s) => s.text.trim().length > 0).map((s) => Math.round(s.fontSize ?? baseFontSize)),
  );
  const hasMixedSizes = distinctSizes.size > 1;
  const lines = splitSegmentsIntoLines(segments);

  let orderedIndex = 1;
  const formattedLines = lines.map((line) => {
    const trimmed = line.text.trim();
    if (!trimmed) {
      orderedIndex = 1;
      return "";
    }
    if (line.listType === "UNORDERED") {
      orderedIndex = 1;
      return `- ${trimmed}`;
    }
    if (line.listType === "ORDERED") {
      const prefix = `${orderedIndex}. `;
      orderedIndex += 1;
      return `${prefix}${trimmed}`;
    }
    orderedIndex = 1;
    if (hasMixedSizes && line.maxFontSize > baseFontSize) {
      const prefix = headingPrefixForRatio(line.maxFontSize / baseFontSize);
      if (prefix) return `${prefix}${trimmed.replace(/^\*\*(.*)\*\*$/, "$1")}`;
    }
    return line.text.trimEnd();
  });

  return { markdown: formattedLines.join("\n").trimEnd(), baseFontSize };
}
