# Comparing within a list

Agreed with the user on 2026-10-14. Built in `src/shared/ranking.ts`, held to `compare.cases.json`
(recorded by `ranking.test.ts`) so Context, the sidebar and the phone agree.

## The idea

Putting a list in order outright is hard; choosing between two is easy, and can be a pleasure. So a
list (a reading list, say) is ranked by "this or that?", as Context offers it on X in place of
scrolling: an activity, which is why it should stay interesting as the list grows. Each entry has a
score worked out from every choice, the best first; nothing has to be settled about the whole list.

- **Scores are a thread's.** The same entry ranks for one list's purpose, not for all.
- **A list can be more than a thread's own entries** (`among`): Context's is everything filed in
  "reading" at any depth, one list, scored as reading's.
- **What's compared:** the thread's entries, not crossed off, not threads themselves.
- **What's asked next:** among the entries that could still be in the top three, the pair whose
  answer would teach the most: a close choice between ones it's unsure of (TrueSkill's match
  quality, times how unsure both are). Never a pair the sitting has asked already (past the top
  three's, the rest of the list's), until every pair has been. A new entry is unsure, so it's
  asked about early, until it's clear whether it's near the top. The sitting's choices so far count,
  though they aren't written yet (`nextPair`'s `going`): without them it asked the same two pairs
  by turns until the sitting was written. Pairs shown but not answered (Context: in another tab, `shown`)
  aren't asked again while there are others, nor the latest two pairs' entries while there are
  enough others: each tab opened is a different choice. With a random source (`rand`), the pair is drawn at random
  among the five that would teach most, so the same state doesn't always ask the same thing.
- **How fast:** answered consistently, the top three of 10 come right in about 18 choices, of 20 in
  about 47, of 40 in about 115 (a simulation, 40 random orders each). With one answer in ten going
  the other way, 20 take about 69. As an activity, more choices are no cost: they keep sharpening
  what's near the top.

## The fact

- **`compare {thread, items, picks}`**: a sitting's choices, written once when it ends (leaving X,
  closing the panel, or every 25 or so, in case of a crash). `items` lists the entries the sitting
  touched; `picks` is flat pairs of positions in it, `[preferred, other, preferred, other, …]`. A
  choice costs a few bytes: about 3 MB a year at 300 a day, where a fact for each would be ~27 MB.
- Scores are never stored: the model replays every sitting, in log order, through TrueSkill (mean
  25, spread 25/3, β half the spread, no draws), with Abramowitz and Stegun's 7.1.26 for erf so
  every client's numbers agree. A year of choices replays in milliseconds.
- A sitting isn't undone: a choice is taken back by choosing again.

## Left for later

- The sidebar showing a list by score (a quiet bar, never the number), and its top first in C.
- Ties ("can't say"): a skip asks something else, and records nothing.
