<script lang="ts">
  import { Bot, MousePointer2 } from "@lucide/svelte";
  import type { PeerCursor } from "#lib/wasm/bridge";

  interface Props {
    peers: PeerCursor[];
  }

  const { peers }: Props = $props();
</script>

<div class="pointer-events-none fixed inset-0 z-10 overflow-hidden" aria-hidden="true">
  {#each peers as peer (peer.client_id)}
    {#if peer.screen_x !== null && peer.screen_y !== null}
      <div
        class="absolute top-0 left-0 flex items-start gap-1 will-change-transform"
        style:transform="translate3d({peer.screen_x}px, {peer.screen_y}px, 0)"
      >
        {#if peer.is_agent}
          <Bot class="size-4 drop-shadow-sm" style="color: oklch(0.65 0.16 {peer.hue});" />
        {:else}
          <MousePointer2
            class="size-4 -translate-x-0.5 -translate-y-0.5 fill-current drop-shadow-sm"
            style="color: oklch(0.65 0.16 {peer.hue});"
          />
        {/if}
        <span
          class="rounded-full px-1.5 py-0.5 text-[10px] font-medium leading-none text-white shadow-sm"
          style="background-color: oklch(0.55 0.15 {peer.hue});"
        >
          {peer.display_name}
        </span>
      </div>
    {/if}
  {/each}
</div>
