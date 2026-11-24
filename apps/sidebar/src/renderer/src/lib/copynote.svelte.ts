// The note on a line of the interface's copy that's open (copyreview.ts, CopyNote.svelte): the
// line, and where it was clicked.
export const note = $state<{ open: { text: string; x: number; y: number } | null }>({ open: null });
