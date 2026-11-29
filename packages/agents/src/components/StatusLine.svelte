<script lang="ts">
  import { Kbd } from "../lib/components/ui/kbd";
  import { cn } from "../lib/utils";
  import { regionLabel } from "../keys/keymap";
  import { nav } from "../keys/nav.svelte";
  import { describePending } from "../keys/sequence";
  import { copy, variant, type Text as Shown } from "../lib/copy";
  import Text from "./Text.svelte";

  const mode = $derived(nav.picker ? "pick" : (nav.editorMode ?? "nav"));
  const kind = $derived(mode.split(" ")[0]);
  /** NAV and PICK are Lite's own modes; the editor's (normal, insert, visual) are vim's names. */
  const modeText: Shown = $derived(kind === "nav" || kind === "pick" ? variant("agents.status.mode", mode) : mode);
  const requestsWaiting = $derived(nav.regions.includes("requests") && nav.region !== "requests");
  const pending = $derived(describePending(nav.pending));
</script>

<footer
  data-status
  class="col-span-full flex h-6 min-w-0 items-center gap-2 overflow-hidden border-t bg-sidebar pr-3 text-[0.6875rem] text-muted-foreground sm:gap-3"
>
  <span
    data-status-mode
    class={cn(
      "flex h-full shrink-0 items-center px-2 font-semibold tracking-wide uppercase",
      kind === "nav" && "bg-muted text-foreground",
      kind === "pick" && "bg-sky-600 text-white",
      kind === "normal" && "bg-primary text-primary-foreground",
      (kind === "insert" || kind === "replace") && "bg-emerald-600 text-white",
      kind === "visual" && "bg-amber-500 text-black",
    )}
  >
    <Text text={modeText} />
  </span>
  {#if nav.editorMode === null && nav.region}
    <span data-status-region class="shrink-0"><Text text={regionLabel(nav.region)} /></span>
  {/if}
  {#if pending}<span class="shrink-0 text-foreground">{pending}</span>{/if}
  {#if nav.confirm}
    <span class="min-w-0 truncate font-medium text-amber-600 dark:text-amber-400">
      <Text text={nav.confirm.message} />
    </span>
  {:else if nav.message}
    <span class="min-w-0 truncate text-foreground"><Text text={nav.message} /></span>
  {/if}
  <span class="min-w-0 flex-1"></span>
  {#if requestsWaiting}
    <span class="flex shrink-0 items-center gap-1.5 text-amber-600 dark:text-amber-400">
      <Text text={copy("agents.status.request_waiting")} />
      <Kbd>gr</Kbd>
    </span>
  {/if}
  <span class="flex shrink-0 items-center gap-1.5"><Kbd>?</Kbd> <Text text={copy("agents.status.keys")} /></span>
</footer>
