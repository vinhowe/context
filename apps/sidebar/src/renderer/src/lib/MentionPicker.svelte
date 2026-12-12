<script lang="ts">
  import { FloatingSurface, Icon } from "@context/ui";
  // The # picker: over the entry box, or under a row being written or edited in place (`editor`:
  // its editor; shown only for the # typed there), over it if there's no room (pickerplace.ts).
  // Its state and keys: mention.svelte.ts.
  import { Copy } from "@context/dev-review";
  import { nameFont } from "./namefont";
  import { place } from "./pickerplace";
  import type { EditorView } from "@codemirror/view";
  import { titleOf } from "$shared/model";
  import { nameContext, nameKey, sharedNames } from "$shared/names";
  import { segmentLabel } from "./outlinepath";
  import { plainTitleOf, UNMASKED } from "./refchips";
  import { store } from "./store.svelte";
  import { view } from "./view.svelte";
  import { acceptMention, mention } from "./mention.svelte";
  import Keys from "./Keys.svelte";

  const { editor }: { editor?: EditorView } = $props();
  const here = $derived(editor ? mention.target?.editor === editor : !mention.target);
  /** Names two threads listed share: each says where it lives and when it was last active. */
  const twins = $derived(sharedNames(mention.items.flatMap((i) => (i.kind === "thread" ? [i.entry] : []))));
  const active = $derived(mention.items[mention.sel]);
  const activeThread = $derived(active?.kind === "thread" || active?.kind === "create");
</script>

{#if here && mention.at && mention.shown}
  <div use:place={!editor} class="absolute inset-x-1.5 z-20">
    <FloatingSurface kind="menu" class="overflow-hidden">
      {#each mention.items as item, i (item.kind === "thread" ? item.entry.id : item.kind)}
        <!-- svelte-ignore a11y_no_static_element_interactions (keyboard selection stays in the editor input while mousedown picks without stealing focus) -->
        <div
          class="flex min-h-7 items-center gap-1.5 rounded-control px-2 py-1 transition-colors {i === mention.sel
            ? 'bg-pod-hover text-foreground'
            : 'text-foreground/80 hover:bg-pod-hover'}"
          onmousedown={(e) => {
            e.preventDefault();
            void acceptMention(item, e.shiftKey ? "⇧click" : "click", e.shiftKey ? "file" : "link");
          }}
        >
          {#if item.kind === "stance"}
            <Icon name="gauge" class="size-3 shrink-0 text-muted-foreground" />
            <span class="min-w-0 flex-1 truncate">
              {#if item.current}<Copy id="sidebar.mention.clear_stance" />{:else}<Copy
                  id="sidebar.mention.stance"
                  params={{ value: item.value }}
                />{/if}
            </span>
          {:else if item.kind === "pin"}
            <Icon name="pin" class="size-3 shrink-0 text-muted-foreground" />
            <span class="min-w-0 flex-1 truncate">{item.label}</span>
          {:else if item.kind === "today"}
            <Icon name="calendar-check" class="size-3 shrink-0 text-muted-foreground" />
            <span class="min-w-0 flex-1 truncate">
              <Copy id="sidebar.mention.today" variant={item.on ? "remove" : "add"} />
            </span>
          {:else if item.kind === "create"}
            <Icon name="plus" class="size-3 shrink-0 text-primary" />
            <span class="min-w-0 flex-1 truncate">
              {#if item.parent}<Copy
                  id="sidebar.mention.new_child"
                  params={{
                    name: item.names.join(" / "),
                    parent: (item.trail ?? [item.parent]).map(segmentLabel).join(" / "),
                  }}
                />{:else}<Copy id="sidebar.mention.new_thread" params={{ name: item.names.join(" / ") }} />{/if}
            </span>
          {:else}
            <span class="min-w-0 flex-1 truncate {nameFont(item.entry)}">
              {#if item.trail?.length}<span class="text-muted-foreground/75">
                  {`${item.trail.map(segmentLabel).join(" / ")} / `}
                </span>{/if}{plainTitleOf(
                store.model,
                item.entry,
                view.hidden.has(item.entry.id) ? UNMASKED : view.hidden,
              )}
            </span>
            {#if !item.trail?.length && twins.has(nameKey(titleOf(item.entry)))}<span
                class="max-w-[55%] shrink-0 truncate text-3xs text-muted-foreground/80"
              >
                {nameContext(store.model, item.entry, Date.now())}
              </span>{/if}
            {#if item.added}<span class="flex shrink-0 items-center gap-0.5 text-3xs text-muted-foreground">
                <Icon name="x" class="size-3" /><Copy id="sidebar.mention.remove" />
              </span>{/if}
          {/if}
        </div>
      {/each}
      {#if activeThread}
        <div
          class="mt-1 flex items-center gap-3 border-t border-pod-border px-2 pt-1.5 pb-1 text-2xs text-muted-foreground/70"
        >
          <span class="inline-flex items-center gap-1">
            <Keys keys="↵" class="h-3.5" /><Copy id="sidebar.mention.link_hint" />
          </span>
          <span class="inline-flex items-center gap-1">
            <Keys keys="⇧↵" class="h-3.5" /><Copy id="sidebar.mention.file_hint" />
          </span>
        </div>
      {:else if !mention.at.root && !mention.at.query}
        <div
          class="mt-1 flex items-center gap-1 border-t border-pod-border px-2 pt-1.5 pb-1 text-2xs text-muted-foreground/70"
        >
          <Keys keys="#1" class="h-3.5" /><Copy id="sidebar.mention.stance_to" /><Keys keys="#5" class="h-3.5" /><Copy
            id="sidebar.mention.set_stance"
          />
        </div>
      {/if}
    </FloatingSurface>
  </div>
{/if}
