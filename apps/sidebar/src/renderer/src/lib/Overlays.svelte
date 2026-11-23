<script lang="ts">
  // What opens over the log: the finder and the ⌥Tab switcher, or help. The sidebar (App.svelte)
  // and a pane of Context's side panel both lay it over their log.
  import { cancelFinder, cyclePicker, pickerFor } from "./pickers";
  import { store } from "./store.svelte";
  import { track } from "./track";
  import { ui } from "./ui.svelte";
  import { view } from "./view.svelte";
  import Help from "./Help.svelte";
  import NamesPicker from "./NamesPicker.svelte";
  import Switcher from "./Switcher.svelte";

  const picker = $derived.by(() => {
    track(store.rev);
    const o = ui.overlay;
    if (o?.kind === "cycle") return cyclePicker();
    return o?.kind === "switcher" ? pickerFor(o) : null;
  });
  const cycleIndex = $derived(ui.overlay?.kind === "cycle" ? ui.overlay.index : undefined);
</script>

{#if picker}
  <div class="absolute inset-x-1.5 top-9 bottom-7 z-10 flex flex-col">
    <Switcher
      {picker}
      cycle={cycleIndex}
      currentId={view.current?.id}
      now={ui.now}
      tags={view.dayTags}
      onclose={cancelFinder}
    />
  </div>
{:else if ui.overlay?.kind === "names"}
  <div class="absolute inset-x-1.5 top-9 bottom-7 z-10 flex flex-col">
    <NamesPicker />
  </div>
{:else if ui.overlay?.kind === "help"}
  <div class="absolute inset-x-1.5 top-9 bottom-7 z-10">
    <Help />
  </div>
{/if}
