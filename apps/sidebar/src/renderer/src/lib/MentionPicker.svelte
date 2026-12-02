<script lang="ts">
  // The # picker: over the entry box, or under a row being written or edited in place (`editor`:
  // its editor; shown only for the # typed there), over it if there's no room (pickerplace.ts).
  // Its state and keys: mention.svelte.ts.
  import { Copy } from "@context/dev-review";
  import { nameFont } from "./namefont";
  import { place } from "./pickerplace";
  import type { EditorView } from "@codemirror/view";
  import { titleOf } from "$shared/model";
  import { nameContext, nameKey, sharedNames } from "$shared/names";
  import { store } from "./store.svelte";
  import { acceptMention, mention } from "./mention.svelte";
  import Keys from "./Keys.svelte";
  import Gauge from "@lucide/svelte/icons/gauge";
  import Pin from "@lucide/svelte/icons/pin";
  import CalendarCheck from "@lucide/svelte/icons/calendar-check";
  import Plus from "@lucide/svelte/icons/plus";
  import X from "@lucide/svelte/icons/x";

  const { editor }: { editor?: EditorView } = $props();
  const here = $derived(editor ? mention.target?.editor === editor : !mention.target);
  /** Names two threads listed share: each says where it lives and when it was last active. */
  const twins = $derived(sharedNames(mention.items.flatMap((i) => (i.kind === "thread" ? [i.entry] : []))));
</script>

{#if here && mention.at && mention.shown}
  <div
    use:place={!editor}
    class="absolute inset-x-1.5 z-20 overflow-hidden rounded-lg border bg-popover py-0.5 text-popover-foreground shadow-lg"
  >
    {#each mention.items as item, i (item.kind === "thread" ? item.entry.id : item.kind)}
      <!-- svelte-ignore a11y_no_static_element_interactions (keyboard selection stays in the editor input while mousedown picks without stealing focus) -->
      <div
        class="mx-0.5 flex items-center gap-1.5 rounded-sm px-1.5 py-0.5 {i === mention.sel
          ? 'bg-accent text-foreground'
          : 'text-foreground/80'}"
        onmousedown={(e) => {
          e.preventDefault();
          void acceptMention(item, "click");
        }}
      >
        {#if item.kind === "stance"}
          <Gauge class="size-3 shrink-0 text-muted-foreground" />
          <span class="min-w-0 flex-1 truncate">
            {#if item.current}<Copy id="sidebar.mention.clear_stance" />{:else}<Copy
                id="sidebar.mention.stance"
                params={{ value: item.value }}
              />{/if}
          </span>
        {:else if item.kind === "pin"}
          <Pin class="size-3 shrink-0 text-muted-foreground" />
          <span class="min-w-0 flex-1 truncate">{item.label}</span>
        {:else if item.kind === "today"}
          <CalendarCheck class="size-3 shrink-0 text-muted-foreground" />
          <span class="min-w-0 flex-1 truncate">
            <Copy id="sidebar.mention.today" variant={item.on ? "remove" : "add"} />
          </span>
        {:else if item.kind === "create"}
          <Plus class="size-3 shrink-0 text-primary" />
          <span class="min-w-0 flex-1 truncate">
            <Copy id="sidebar.mention.new_thread" params={{ name: item.name }} />
          </span>
        {:else}
          <span class="min-w-0 flex-1 truncate {nameFont(item.entry)}">{titleOf(item.entry)}</span>
          {#if twins.has(nameKey(titleOf(item.entry)))}<span
              class="max-w-[55%] shrink-0 truncate text-[0.625rem] text-muted-foreground/80"
            >
              {nameContext(store.model, item.entry, Date.now())}
            </span>{/if}
          {#if item.added}<span class="flex shrink-0 items-center gap-0.5 text-[0.625rem] text-muted-foreground">
              <X class="size-3" /><Copy id="sidebar.mention.remove" />
            </span>{/if}
        {/if}
      </div>
    {/each}
    {#if !mention.at.query}
      <div
        class="flex items-center gap-1 border-t border-border px-2 pt-1 pb-0.5 text-[0.625rem] text-muted-foreground/70"
      >
        <Keys keys="#1" class="h-3.5" /><Copy id="sidebar.mention.stance_to" /><Keys keys="#5" class="h-3.5" /><Copy
          id="sidebar.mention.set_stance"
        />
      </div>
    {/if}
  </div>
{/if}
