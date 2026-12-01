<script lang="ts">
  import { nav } from "../keys/nav.svelte";
  import { mruStore } from "../lib/mru.svelte";
  import type { SurfacePaletteProvider } from "../lib/palette-provider";
  import type { QuickActionId, SwitchTarget } from "../lib/switcher";
  import Help from "./Help.svelte";
  import MruSwitcher from "./MruSwitcher.svelte";
  import Picker from "./Picker.svelte";
  import QuickSwitcher from "./QuickSwitcher.svelte";

  const {
    targets,
    currentKey,
    hasOutliner,
    hasCanvas = false,
    paletteProviders = [],
    onSelectTarget,
    onSelectAction,
  }: {
    targets: readonly SwitchTarget[];
    currentKey: string | null;
    hasOutliner: boolean;
    hasCanvas?: boolean | undefined;
    paletteProviders?: readonly SurfacePaletteProvider[] | undefined;
    onSelectTarget: (target: SwitchTarget) => void;
    onSelectAction: (action: QuickActionId) => void;
  } = $props();
</script>

{#if nav.help}<Help />{/if}
{#if nav.picker}<Picker picker={nav.picker} />{/if}
{#if mruStore.mode === "quick"}
  <QuickSwitcher
    {targets}
    {currentKey}
    {hasOutliner}
    {hasCanvas}
    providers={paletteProviders}
    {onSelectTarget}
    {onSelectAction}
  />
{:else if mruStore.mode === "mru"}
  <MruSwitcher {currentKey} onCommit={onSelectTarget} />
{/if}
