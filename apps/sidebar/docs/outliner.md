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
- **Backlinks** are entries whose text refers to it (`[[ID]]`), not filed in it, unordered, after
  the children. Filing one makes it a child, at the end of the order.
- **A line of the document can be lifted out** into a child: how an offshoot starts.
- **The root is a view, not a thread:** Today, the week and the month (the user chose those
  three), their headings drawn as the view's own and not editable, everything under them real
  entries with every key. It replaces collapsed glance.
- **A day's, week's and month's names are derived** (`buffer {span, of}`, said by the locale):
  never editable, and drawn so.

## Steps

1. `title`, entries drawn by their name or first line, `:rename` setting it, and a picker for which
   of today's threads' first lines are names (the short ones checked to begin with; nothing
   written to the real log before the user has looked).
2. The focused view: document, children as an outline, backlinks, parents in the header, and
   keys up to a parent and into a child.
3. The root view, in place of glance.

Later, not blocking: the phone reads `title`; perhaps a new log epoch (the hub's log name) that
compacts the log, once this settles (the user expects something like LiveStore in time).
