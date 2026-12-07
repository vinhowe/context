// Small DOM/clipboard helpers shared by Editor.svelte to keep the component concise.

/** All Files from a clipboard paste or drag-and-drop DataTransfer, preserving order without duplicates. */
export function clipboardFiles(data: DataTransfer | null | undefined): File[] {
  if (!data) return [];
  const fromItems: File[] = [];
  for (const item of data.items) {
    if (item.kind !== "file") continue;
    const file = item.getAsFile();
    if (file) fromItems.push(file);
  }
  if (fromItems.length > 0) return fromItems;
  return [...data.files];
}

/** First image File from a clipboard paste or drag-and-drop DataTransfer, if any. */
export function clipboardImageFile(data: DataTransfer | null | undefined): File | null {
  return clipboardFiles(data).find((file) => file.type.startsWith("image/")) ?? null;
}

/** Whether a drag event carries files (as opposed to text or internal drag payloads). */
export function hasDraggedFiles(data: DataTransfer | null | undefined): boolean {
  if (!data) return false;
  if ([...data.types].includes("Files")) return true;
  return data.files.length > 0;
}
