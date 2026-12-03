<script lang="ts">
  import { FloatingSurface, Kbd } from "@context/ui";
  import {
    BINDINGS,
    CANVAS_BINDINGS,
    EMBEDDED_BINDINGS,
    OUTLINER_BINDINGS,
    helpFor,
    regionLabel,
    type Binding,
  } from "../keys/keymap";
  import { nav } from "../keys/nav.svelte";
  import { copy, plain, type CopyRef } from "../lib/copy";
  import Text from "./Text.svelte";

  interface Row {
    readonly action?: string;
    readonly keys: string[];
    readonly help: CopyRef;
  }

  const groupOf = (binding: Binding): CopyRef => {
    if (binding.scope === "global") return copy("agents.help.everywhere");
    const [only, ...more] = binding.scope;
    return only === undefined || more.length > 0 ? copy("agents.help.any_list") : regionLabel(only);
  };

  /** The keymap grouped for reading: one row per action, its keys side by side. */
  const allBindings: readonly Binding[] = [
    ...BINDINGS,
    ...(nav.hasGlobal("exit") ? EMBEDDED_BINDINGS : nav.hasGlobal("goOutliner") ? OUTLINER_BINDINGS : []),
    ...(nav.hasGlobal("goCanvas") ? CANVAS_BINDINGS : []),
  ];
  const groups: { readonly name: CopyRef; readonly rows: Row[] }[] = [];
  for (const binding of allBindings) {
    const name = groupOf(binding);
    let group = groups.find((candidate) => candidate.name.copy === name.copy);
    if (!group) groups.push((group = { name, rows: [] }));
    let row = group.rows.find((candidate) => candidate.action === binding.action);
    if (!row) group.rows.push((row = { action: binding.action, keys: [], help: helpFor(binding) }));
    row.keys.push(binding.keys.join(""));
  }
  const everywhereGroup = groups.find((candidate) => candidate.name.copy === "agents.help.everywhere");
  everywhereGroup?.rows.push({ keys: ["Cmd+S", "Ctrl+S"], help: copy("agents.sidebar.toggle") });
  const issuesGroup = groups.find((candidate) => candidate.name.copy === "agents.region.issues");
  const undoRow = issuesGroup?.rows.find((candidate) => candidate.action === "undoIssue");
  undoRow?.keys.push("Cmd+Z", "Ctrl+Z");

  const EDITOR_ROWS: readonly Row[] = [
    { keys: ["Esc"], help: copy("agents.help.editor_normal") },
    { keys: ["Esc"], help: copy("agents.help.editor_leave") },
    { keys: ["Cmd+Enter", "Ctrl+Enter"], help: copy("agents.help.editor_send") },
    { keys: ["Cmd+Shift+Enter", "Ctrl+Shift+Enter"], help: copy("agents.help.editor_steer") },
    { keys: ["Enter"], help: copy("agents.help.editor_newline") },
    { keys: ["…"], help: copy("agents.help.editor_vim") },
  ];
</script>

<div
  class="fixed inset-0 z-50 grid place-items-center bg-background/70 backdrop-blur-[2px]"
  role="dialog"
  data-key-scope="overlay"
  aria-label={plain(copy("agents.help.title"))}
>
  <FloatingSurface kind="dialog" class="max-h-[85vh] w-[min(56rem,94vw)] overflow-auto p-0">
    <header class="flex min-h-10 flex-wrap items-center gap-x-3 gap-y-1 border-b border-pod-border px-4 py-1.5">
      <span class="text-xs font-semibold"><Text text={copy("agents.help.title")} /></span>
      <span class="flex items-center gap-1.5 text-muted-foreground">
        <Text text={copy("agents.help.counts")} /><Kbd>5j</Kbd>
      </span>
      <span class="flex items-center gap-1.5 text-muted-foreground">
        <Kbd>Esc</Kbd><Kbd>?</Kbd><Text text={copy("agents.help.close")} />
      </span>
    </header>
    <div class="columns-1 gap-8 p-4 md:columns-2">
      {#each [...groups, { name: copy("agents.help.composer"), rows: EDITOR_ROWS }] as group (group.name.copy)}
        <section class="mb-4 break-inside-avoid">
          <h2 class="mb-1.5 text-[0.625rem] font-medium tracking-wider text-muted-foreground uppercase">
            <Text text={group.name} />
          </h2>
          <table class="w-full border-collapse">
            <tbody>
              {#each group.rows as row, index (index)}
                <tr class="border-b border-border/50 last:border-0">
                  <td class="w-px py-1 pr-4 align-top whitespace-nowrap">
                    <span class="flex gap-1">
                      {#each row.keys as key, keyIndex (keyIndex)}<Kbd>{key}</Kbd>{/each}
                    </span>
                  </td>
                  <td class="py-1"><Text text={row.help} /></td>
                </tr>
              {/each}
            </tbody>
          </table>
        </section>
      {/each}
    </div>
  </FloatingSurface>
</div>
