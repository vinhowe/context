<script lang="ts">
  import { Copy, copyText, getCopyStore } from "@context/dev-review";
  import CanvasTooltip from "#lib/components/CanvasTooltip.svelte";
  import { Button, Separator } from "@context/ui";
  import type { LinkUnfurlSize, LinkUnfurlStyleView } from "#lib/wasm/bridge";

  interface Props {
    linkUnfurlStyle: LinkUnfurlStyleView;
    hasPreceding: boolean;
    onSetLinkUnfurlSize: (size: LinkUnfurlSize) => void;
  }

  const p: Props = $props();
  const copyStore = getCopyStore();

  const sizes: { id: LinkUnfurlSize; copyId: string; tooltipCopyId: string }[] = [
    { id: "small", copyId: "link_unfurl.size_small", tooltipCopyId: "link_unfurl.size_small_tooltip" },
    { id: "big", copyId: "link_unfurl.size_big", tooltipCopyId: "link_unfurl.size_big_tooltip" },
  ];
</script>

{#if p.hasPreceding}
  <Separator />
{/if}

<div class="flex shrink-0 items-center gap-0.5" data-link-unfurl-inspector>
  {#each sizes as opt (opt.id)}
    {@const active = p.linkUnfurlStyle.size === opt.id}
    {@const tooltip = copyText(copyStore, opt.tooltipCopyId).text}
    <CanvasTooltip label={tooltip} side="top">
      <Button
        data-link-unfurl-size={opt.id}
        variant={active ? "default" : "ghost"}
        aria-pressed={active}
        aria-label={tooltip}
        class="px-2 text-xs"
        onclick={() => p.onSetLinkUnfurlSize(opt.id)}
      >
        <Copy id={opt.copyId} />
      </Button>
    </CanvasTooltip>
  {/each}
</div>
