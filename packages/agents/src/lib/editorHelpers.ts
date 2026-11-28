// Small DOM/clipboard helpers shared by Editor.svelte to keep the component concise.

/** First image File from a clipboard paste or drag-and-drop DataTransfer, if any. */
export function clipboardImageFile(data: DataTransfer | null | undefined): File | null {
  if (!data) return null;
  for (const item of data.items) {
    if (item.kind === "file" && item.type.startsWith("image/")) {
      const file = item.getAsFile();
      if (file) return file;
    }
  }
  for (const file of data.files) {
    if (file.type.startsWith("image/")) return file;
  }
  return null;
}
