# A thread's notes as its plan

Agreed with the user on 2026-10-14.

## Why

A thread is a log: good for capture, bad for the shape of a plan, whose next step, open question and
decision are scattered through history. The user wants intention encoded and found very easily, from
"concepts of a plan" to concrete ones.

## What's built

- **The notes are the thread's plan**: a real document at the top of the thread, foregrounded and
  whole, edited in place with the full editor (`b`: live markdown, vim, HTML rendered off the
  cursor's lines), or in a window of its own (`:notes`, ⤢). Plain text: prose, lists, `- [ ]`,
  headings. Text holds no hidden state, so it can be edited as freely as you like.
- Editing them edits the notes alone; the thread's name stays the header (`:rename`).
- `b` goes back to where you were in them, as a note reopened does (this device's, not a fact).
- **Entries stay entries**, filed in the thread and listed below the notes, changed by explicit keys
  as before.

No new facts: a thread's notes are its text (`edit`).

## Tried and taken out: entries in the notes

Built and removed the same day (2026-10-14). Links to entries by id in the notes
(`[title](entry:ID)`, a `[[` picker that found entries by what they say), entries the notes linked
"placed" above the rest "captured", and a line made an entry by a command about one (`:due` on it).
The user nixed it: not confident it wouldn't stay kludgey. As built, a linked entry was a chip in the
text with none of a row's keys, shown twice (in the notes and as a row), its id in view while
editing, and a line became an entry only through `:` commands. If it comes back, it has to be
better than that: linked entries drawn in place as real rows (`j`/`k` reach them, every entry key
works), each shown once, a link one solid unit in the editor, and the ordinary keys on a plain line.

Names find, ids identify, for threads too (2026-10-15, `src/shared/names.ts`): thread names aren't
unique; a typed name that several live threads share is offered as a choice, never one taken.

## References instead (2026-10-14)

What the user wanted from links, without placement: any entry's text (the notes too) can refer to
another entry as `[[ID]]`, its id alone (`src/shared/refs.ts`), since what an entry says changes.
`[[` searches entries by what they say and writes it; wherever text is shown it's a chip with the
entry's title now; in an editor the cursor steps over a chip as one thing and `gd` goes to it. A
reference says nothing about order or placement: the thread's entries are listed as before.
