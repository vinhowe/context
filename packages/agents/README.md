# T3 Lite

A small Svelte 5 client for a [T3 Code](https://github.com/pingdotgg/t3code) server: a thread list, a transcript, a composer, approval and question cards, Stop, projects and SSH machines, all from the keyboard. It builds on upstream T3's own client packages, read from a submodule, and shows how little of T3's web app a client needs.

## Run it

Lite needs upstream T3's client packages, from the submodule at `vendor/t3code`, installed with T3's own toolchain (its `packageManager` and lockfile), then a T3 server of the same release:

```sh
git submodule update --init vendor/t3code
pnpm -C vendor/t3code install --filter '@t3tools/client-runtime...' --filter '@t3tools/shared...' --filter '@t3tools/contracts...'
pnpm install
# terminal 1: a server from npm, the release the submodule is pinned to
npx t3@0.1.13 serve --port 13773
# terminal 2: Lite's dev server, which proxies the server's API and socket so both share an origin
T3_SERVER_URL=http://127.0.0.1:13773 pnpm -C apps/lite dev
```

Open `http://localhost:5833/#token=<token>`, with a token from `npx t3@0.1.13 pair`. The token is traded for a session cookie, so later visits need none until the session ends.

**Bumping T3:** move the submodule to a new release tag in its own commit, reinstall it as above, run the matching `t3` server, and fix what broke (it lands in `lib/t3.ts` and `lib/machines.ts`). If that T3 needs a newer `effect` than note-agent has, move note-agent's first: Lite runs T3's packages on note-agent's copy (`resolve.dedupe` in `vite.config.ts`, `paths` in `tsconfig.json`).

## How it fits together

| File | What it does |
| --- | --- |
| `src/lib/runtime.ts` | client-runtime's connection layer with the platform services it needs: the connection catalog (`catalog.ts`), a registration for this page's origin, the SSH gateway (`ssh.ts`), and stand-ins that refuse T3 Connect. |
| `src/lib/atoms.svelte.ts` | The Svelte binding for Effect atoms. `read(atom)` is the whole of it. |
| `src/lib/t3.ts`, `src/lib/machines.ts` | Every atom and command the UI uses: threads, projects and providers; the machine list and SSH onboarding. Upstream renames break these, not the components. |
| `src/lib/copy.ts`, `src/components/Text.svelte` | UI copy from the repo's catalog (see Copy). |
| `src/keys/*` | The keyboard: one key table, cursors, sequences, the picker. |
| `src/components/*` | The UI. `Item.svelte` renders the common transcript item types and summarizes the rest in one line. |

Threads start with `orchestration.launchThread`; messages, Stop, approvals, answers and archiving go through `orchestration.dispatchCommand`. Thread and shell state come from client-runtime's own atoms, the same ones T3's web app reads.

## Look

Context's: `@context/ui-theme` (achromatic OKLCH grayscale, concentric radii, DM Sans) and [shadcn-svelte](https://shadcn-svelte.com) components in the Mira style, using the theme's radii (`rounded-control`, `rounded-panel`, `rounded-popover`). Components go in `src/lib/components/ui`, added with `npx shadcn-svelte@latest add <component>`.

Lite keeps to components that never take focus (button, badge, kbd). Ones that trap focus or own keys (dialog, select, combobox) would break the keyboard rules below.

## Copy

Every word Lite says is an entry in `copy/catalog.toml` under `lite.*`: draft entries render in Comic Relief, approved ones in DM Sans, and data (titles, paths, model names, the agent's words) is never copy. All of Lite's entries start as draft, wording taken from T3 included; approving is the user's, in dev-review's copy review (Inspect, bottom right, in dev builds), which also pins feedback on any element into `.local/ui-feedback.json`.

## In the desktop app

Inside T3 Code's Electron window, Lite reads the app's own backend from the desktop bridge (`getLocalEnvironmentBootstraps`, `getLocalEnvironmentBearerToken`) instead of using the page's origin and a cookie, and SSH machines come from the app (see Machines). Running the desktop app's dev mode with Lite as its window needs a full install of the submodule (`node scripts/dev-runner.ts dev:desktop --dev-url <Lite's URL>` there); that isn't set up in this repo yet.

## Keyboard

Everything works from the keyboard, vim style. Press `?` for every key. The status line shows the mode (`NAV`, or the composer's vim mode), the region, pending keys and counts.

- **Regions:** the thread list, the transcript, the request cards and the new-thread form each have a cursor. `H`/`L` (or Tab) move between regions; `j`/`k`, `gg`/`G` and counts move inside one. `J`/`K` open the next and previous thread from anywhere. `i` writes in the composer and `gn` starts a new thread.
- **New thread:** project, provider, model and access each have a row. `p`, `v`, `m`, `a` (or Enter on a row) open a fuzzy-filter picker: type to narrow, arrows or Ctrl+N/P to move, Enter to pick, Esc to close. The picker is a mode of the app, not a text field, so it adds no third key owner. The last choices are remembered.
- **Machines:** inside the desktop app the form starts with a Machine row (`e`). Its picker lists this machine, any saved ones, and **Connect over SSH…**, which lists hosts from `~/.ssh/config` and `known_hosts` or takes `user@host:port`. The desktop app does the work, exactly as for the full app: it starts or installs a T3 server on the host and tunnels to it, and client-runtime pairs, saves and reconnects. Saved machines live in the desktop app's connection catalog, shared with the full app. When that app cannot use the OS keychain (an unsigned dev build), a machine stays connected until Lite reloads and is not saved. The sidebar groups threads by machine, a thread on another machine names it in its header, and links carry the machine. SSH password prompts open a picker that shows dots.
- **Projects:** the project picker lists active projects pinned first, then by latest thread, as the full app does, then **No project** (the server's Scratch folder) and **Add a project folder…**. `A` opens that folder browser directly. It works like the full app's add-project palette: it starts at the server's add-project folder setting (or `~/`), the rows are the typed folder's subfolders, and Tab completes like a shell. Enter on a folder goes into it; Enter on the first row adds the typed path, creating the folder if it is missing. A folder that is already a project opens it, and an archived one is restored. `..` goes up, and dot folders show once you type a dot.
- **The composer** is CodeMirror with [@replit/codemirror-vim](https://github.com/replit/codemirror-vim), a complete vim: motions, operators, text objects, registers, undo, `:` and `/`. Esc goes to normal mode; a second Esc goes back to the app. Enter sends unless vim is in the middle of a command; Shift+Enter adds a line.

The rules below remove whole classes of keyboard bugs by construction rather than case by case:

| Rule                                                                                                                                                                                                                                            | Bug class it removes                                                           |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| A key belongs to the editor it was typed in, otherwise to the app. There are no other text inputs: pickers and options are app-drawn, not native controls.                                                                                      | Keys landing in the wrong place; mode out of sync with focus.                  |
| Outside editors the app takes every plain key. Ctrl and scroll keys go to the browser unless bound, and Ctrl+C copies when text is selected.                                                                                                    | A stray Enter or Space pressing a focused button or link.                      |
| Cursors hold ids, never indexes (`keys/cursor.ts`).                                                                                                                                                                                             | The cursor jumping to another thread or item as the lists update live.         |
| Nothing moves the keyboard by itself: a request card shows a hint (`gr`) instead, and held keys repeat only movement. In the request cards, a key acts only on the entry you chose; if that entry is gone, the first key just moves the cursor. | A stray Enter approving a request that just appeared or slid under the cursor. |
| If the field you are typing in closes (its request ends), keys are held until Esc.                                                                                                                                                              | The rest of a sentence running as commands.                                    |
| Outside editors only the app's root element holds focus; a clicked button or link keeps none.                                                                                                                                                   | A modified key (Ctrl+Space, Ctrl+Enter) pressing the last clicked control.     |
| Answers and sends are guarded while in flight, and archiving asks first.                                                                                                                                                                        | Double answers and accidental archives.                                        |
| No binding is a prefix of another, which the tests check, so a sequence completes the moment it matches and nothing waits on a timeout.                                                                                                         | Timing-dependent key sequences.                                                |
| One table (`keys/keymap.ts`) drives the key handling, the `?` help and the tests.                                                                                                                                                               | Help that drifts from what the keys actually do.                               |

`pnpm -C apps/lite test` runs the unit tests: the key core, the folder browser, SSH targets, copy and markdown.

## What it leaves out

- Attachments, mentions and slash commands: the composer is plain text.
- Worktrees: threads run in the project root.
- Settings, diffs, terminals, PR review, file previews, the command palette and the browser pane.
- Cloning a repository or creating a new one as a project: Add takes a local folder.
- T3 Connect, adding a saved remote by URL, and the offline cache. Machines cannot be renamed or forgotten from Lite yet.
- Turn items whose text the server omits from the snapshot show `(text not loaded)`; the web app fetches those on demand.

## Checked

In this repo, against `t3@0.1.13` from npm with Codex: a thread started with No project ran `hostname` and answered, in the new look. A headless browser drove the 73-check keyboard script (every region's keys, vim in the composer, help, the archive prompt, which keys reach the browser, mouse-then-key mixes, then 600 random keys checking that no text leaks into the composer and the mode matches focus) and the 23-check add-project script (Tab completion, going into folders, creating a missing folder, re-adding an existing one, a fast double Enter). Both scripts live outside the repo. Typecheck, lint, format, knip, the size ratchet and the unit tests pass for Lite.

Before the move into this repo, in the T3 fork: approvals in "Ask before everything" mode, Stop during a long command, and an SSH machine (the desktop app on a Mac connected to a Linux machine, where a thread ran `hostname`). Not yet repeated here, and not yet seen on photon from this repo.
