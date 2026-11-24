// Serif for prose, sans for names (the user, 2026-11-23). A name picks a thing out: a title said
// (a named thread's; a day's, week's or month's has its period's), drawn in plain sans wherever
// it's shown: a row, the header, a chip, a picker. With no name, an entry's first line stands in
// for one, and that's its prose, so serif. (Plain sans: what the user wrote, so never the
// interface's copy font, and copy review leaves it be.)
import type { Entry, Id } from "$shared/model";
import { store } from "./store.svelte";

/** The font class for an entry's label: sans for its name, serif for a first line. */
export const nameFont = (e: Entry | undefined): string => (e?.title ? "font-plain" : "font-body");

/** The same, by id. */
export const nameFontOf = (id: Id): string => nameFont(store.model.get(id));
