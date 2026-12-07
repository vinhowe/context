import { describe, expect, it } from "vitest";

import { clipboardFiles, clipboardImageFile, hasDraggedFiles } from "./editorHelpers";

function makeFile(name: string, type: string): File {
  return new File(["hello"], name, { type });
}

function makeDataTransfer(opts: {
  readonly items?: readonly { readonly kind: string; readonly type: string; readonly file: File | null }[];
  readonly files?: readonly File[];
  readonly types?: readonly string[];
}): DataTransfer {
  const items = (opts.items ?? []).map((entry) => ({
    kind: entry.kind,
    type: entry.type,
    getAsFile: () => entry.file,
  }));
  return {
    items,
    files: opts.files ?? [],
    types: opts.types ?? [],
  } as unknown as DataTransfer;
}

describe("editorHelpers", () => {
  it("extracts all files from DataTransfer.items without duplicating DataTransfer.files", () => {
    const img = makeFile("a.png", "image/png");
    const pdf = makeFile("doc.pdf", "application/pdf");
    const dt = makeDataTransfer({
      items: [
        { kind: "string", type: "text/plain", file: null },
        { kind: "file", type: img.type, file: img },
        { kind: "file", type: pdf.type, file: pdf },
      ],
      files: [img, pdf],
    });
    expect(clipboardFiles(dt)).toEqual([img, pdf]);
  });

  it("falls back to DataTransfer.files when items yields no files", () => {
    const img = makeFile("shot.webp", "image/webp");
    const dt = makeDataTransfer({ items: [], files: [img] });
    expect(clipboardFiles(dt)).toEqual([img]);
  });

  it("finds the first image file with clipboardImageFile", () => {
    const pdf = makeFile("doc.pdf", "application/pdf");
    const img = makeFile("shot.png", "image/png");
    const dt = makeDataTransfer({ files: [pdf, img] });
    expect(clipboardImageFile(dt)).toBe(img);
    expect(clipboardImageFile(makeDataTransfer({ files: [pdf] }))).toBeNull();
    expect(clipboardImageFile(null)).toBeNull();
  });

  it("detects file drags via types or files", () => {
    expect(hasDraggedFiles(makeDataTransfer({ types: ["Files"] }))).toBe(true);
    expect(hasDraggedFiles(makeDataTransfer({ files: [makeFile("a.png", "image/png")] }))).toBe(true);
    expect(hasDraggedFiles(makeDataTransfer({ types: ["text/plain"] }))).toBe(false);
    expect(hasDraggedFiles(null)).toBe(false);
  });
});
