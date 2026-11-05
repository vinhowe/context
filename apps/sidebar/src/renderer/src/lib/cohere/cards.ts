// What a card shows, from its entry (the corner's, the grid's and the deal's alike).
import type { Id, Model } from "$shared/model";
import { css } from "./colour";
import { faceOf, type Face } from "./face";
import { foilFlat, metalOf } from "./light";
import { quirksOf, type Quirks } from "./quirks";
import { plainWords } from "$shared/cohere";

export interface Card {
  id: Id;
  words: string;
  quirks: Quirks;
  face: Face;
  /** The foil's colour as the flat card shows it. */
  foil: string;
}

export function cardOf(m: Model, id: Id): Card {
  const quirks = quirksOf(id);
  const face = faceOf(id);
  return {
    id,
    words: plainWords(m.get(id)?.text ?? ""),
    quirks,
    face,
    foil: css(foilFlat(face.dye, metalOf(quirks.metal))),
  };
}
