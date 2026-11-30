<script lang="ts">
  import { MousePointer2 } from "@lucide/svelte";
  import { CANVAS_Z } from "#lib/canvas-layers";
  import PeerKindIcon from "#lib/components/PeerKindIcon.svelte";
  import { peerAvatarColor, resolvePeerKind } from "#lib/presence-display";
  import type { PeerCursor } from "#lib/wasm/bridge";

  interface Props {
    peers: PeerCursor[];
  }

  const { peers }: Props = $props();
</script>

<div
  data-peer-cursors
  class="pointer-events-none fixed inset-0 overflow-hidden"
  style:z-index={CANVAS_Z.peerCursors}
  aria-hidden="true"
>
  {#each peers as peer (peer.client_id)}
    {#if peer.screen_x !== null && peer.screen_y !== null}
      {@const kind = resolvePeerKind(peer)}
      <div
        class="absolute top-0 left-0 flex items-start gap-1 will-change-transform"
        style:transform="translate3d({peer.screen_x}px, {peer.screen_y}px, 0)"
      >
        <MousePointer2
          class="size-4 -translate-x-0.5 -translate-y-0.5 fill-current drop-shadow-sm"
          style="color: oklch(0.65 0.16 {peer.hue});"
        />
        <span
          class="inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-medium leading-none text-white shadow-sm"
          style:background-color={peerAvatarColor(peer.hue)}
        >
          <PeerKindIcon {kind} class="size-2.5 shrink-0 text-white" />
          <span>{peer.display_name}</span>
        </span>
      </div>
    {/if}
  {/each}
</div>
