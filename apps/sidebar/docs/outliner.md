# The thread view as an outliner

Agreed with the user on 2026-11-22 and 23. Being built in steps; this says what was decided and
what's done.

## Why

The thread view is title-forward: a thread's first line is its name, shown as a header, its notes
a separate document, and a thread is something you declare by naming it. The user wants it to feel
like an outliner: "the strictness of the thread should sort of disappear. I should be able to create
a little offshoot and turn it into a formal research direction later, giving it a nice little
shortcut name as needed." It's a graph, "as many parents as we like, even if most only have one",
and moving to any parent or child should be easy.

## Decided

- **A name is optional, and apart from the text.** `title {entry, title}` (null: none) gives an
  entry a short name, a handle for chips, pickers and parents. An entry without one is shown by
  its first line. The text is the entry's document.
- **Additive, so the phone isn't blocked.** Nothing rewrites text: a named thread's text keeps its
  first line, which is what the phone still shows by (it skips facts it doesn't know). Where that
  first line is the name, the document leaves it out, so it isn't shown twice, and editing the
  document keeps it. Renaming edits that line too, so the phone follows; a name given to an
  entry whose first line is something else (an offshoot's paragraph) is the sidebar's alone until
  the phone reads `title`.
- **The focused entry fills the view:** its parents as chips (every one), its name small, its
  document (prose, with bullets as text: two zones, the user's choice), then its children, then
  its backlinks.
- **Children are what's filed in it,** in its order (`order {thread, order}`, each parent its own,
  as now), always as an outline (no day dividers or time among them; when they were written is
  the day's log's to say), folding inline as an outliner's do. A child open higher up the same
  path is a link, not expanded again, so a loop stays finite.
- **Backlinks** are entries whose text refers to it (`[[ID]]`), not filed in it, newest first with
  day-buffer and thread origin headers, folded by default on arrival after the children. Filing (`f`)
  or moving (`m`) one makes it a child and drops selection at its new position.
- **A line of the document can be lifted out** into a child: how an offshoot starts.
- **The root is a view, not a thread:** Today, the week and the month (the user chose those
  three), their headings drawn as the view's own and not editable, everything under them real
  entries with every key. It replaces collapsed glance.
- **A day's, week's and month's names are derived** (`buffer {span, of}`, said by the locale):
  never editable, and drawn so.

## Steps

1. Built (ee3813a): `title`, entries drawn by their name or first line, `:rename` setting it, and
   `:names`, which says which threads' first lines are names (the short ones checked to begin
   with).
2. Built: the focused view.
   - With no name said, an entry's whole text is its document (`titles.ts`); its first line labels
     it wherever a short label is needed. `:rename` on one leaves its text as it is.
   - A day's, week's or month's thread has its period's name (`buffer` sets it), drawn quiet in the
     header; `:rename` there says no.
   - The header: the threads it's in first, then its name, then its text, all the size rows are.
   - One size of text (the user: "the only thing we should change is indentation levels"); a
     thread row's name wraps. A long entry keeps its "N more lines" cap, `l` to see it all (the
     user liked that one).
   - Children: always an outline (no days, sittings or time among them, in any thread); a fold
     shows all it holds, in that thread's order (By area's folds stay a peek of the newest).
   - Linked from: backlinks (`refs.ts` `Backlinks`, kept as texts are written; `backlinks.ts`), a
     section after the children that starts folded on arrival, sorted newest first with day-buffer
     and thread origin headers; `f` files one here and `m` moves it straight here, dropping
     selection at its new position.
   - `gd` on a thread's own entry goes into it (an outliner's zoom); `_` goes up to the parent you
     came from (the one in the ⌥Tab stack), or the only one, else offers them.
3. Built: glance as a view. One outline, no header code of its own: no title, its headings rows
   (fixed, a bullet, the period's name), its lines a level in under them. With it, the leftovers
   went: a thread's row is its text like any row (no name link, count or age), a bullet on every
   row (the quiet line too), no count in the header. A view is named with a view's mark
   ("Glance", "Threads", "Pins", "Log": `ViewName.svelte`), so it isn't taken for a thread. Next
   views: filter-like, fixed parts and real entries under them.

4. Being built (agreed 2026-11-23): writing in the outline, not the entry box. Built: `o` / `O`
   in place, ↵ and ⇧↵, the box on `n`, j / k between rows while editing, Tab / ⇧Tab and >> / <<.
   `#` in a new row (its choices, as the box's). Next: the box summoned.
   - `o` / `O` open a new row in place, after or before the selected one, as its sibling (filed
     where it's shown). `i` / `a` / `e` edit a row in place, as now.
   - While writing a row: ↵ a new line in it, ⇧↵ the next row (the user's choice, against the
     outliner habit, since entries are often paragraphs). Tab / ⇧Tab make it a child of the row
     above or take it a level out (in normal mode `>` / `<`).
   - `#` in a row links a thread inline on `↵`/`⇥` (surfacing in its `Linked from`) or files into
     it on `⇧↵`, as the box does, so many parents don't need the box.
   - Getting somewhere to write is the finder's (Space, a name, ↵, then `o`).
   - The box becomes capture from anywhere, summoned (not always at the foot), for writing into
     somewhere else without going there; with rows written in place, per-place drafts go.
5. Then: "N in no thread" leaves the Threads view's header for a "No thread" row at its end (a
   view's mark, as the finder's row), ↵ to what's unfiled.
6. Then a spike for the rebuild (LiveStore over SQLite, maybe Drizzle): whether our log stays the
   source and feeds it, or the hub and phone move to LiveStore's sync (the phone is Swift); and
   whether Drizzle adds anything beside LiveStore's own queries. The behavior record is the guard.

Later, not blocking: the phone reads `title`; perhaps a new log epoch (the hub's log name) that
compacts the log, once this settles (the user expects something like LiveStore in time).
