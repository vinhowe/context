// :predict on the selected row (or the thread on screen): how it'll feel, said before trying it,
// which makes it a challenge (challenge.ts); alone, it takes the prediction away. One undo.
import { titleOf, type Id } from "$shared/model";
import { perform } from "./history";
import { outline } from "./selection.svelte";
import { store } from "./store.svelte";
import { flash } from "./ui.svelte";
import { view } from "./view.svelte";

export async function predictCommand(words: string, opened?: Id): Promise<void> {
  const entry = opened ?? outline.selected?.id ?? view.current?.id;
  if (!entry) {
    flash("Nothing to predict about", "warn");
    return;
  }
  const said = words.trim();
  await perform("predict", [{ type: "predict", data: { entry, words: said } }]);
  const title = titleOf(store.model.get(entry));
  flash(said ? `${title}: a challenge, u to undo` : `${title}: no prediction, u to undo`);
}
