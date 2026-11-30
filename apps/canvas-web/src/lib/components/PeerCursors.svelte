<script lang="ts">
  import { Cpu, Globe, Laptop, MousePointer2, Tablet, User } from "@lucide/svelte";
  import { CANVAS_Z } from "#lib/canvas-layers";
  import type { ClientKind, PeerCursor } from "#lib/wasm/bridge";

  interface Props {
    peers: PeerCursor[];
  }

  const { peers }: Props = $props();

  function peerKind(peer: PeerCursor): ClientKind {
    if (peer.client_kind) return peer.client_kind;
    return peer.is_agent ? "agent" : "web";
  }
</script>

<div
  data-peer-cursors
  class="pointer-events-none fixed inset-0 overflow-hidden"
  style:z-index={CANVAS_Z.peerCursors}
  aria-hidden="true"
>
  {#each peers as peer (peer.client_id)}
    {#if peer.screen_x !== null && peer.screen_y !== null}
      {@const kind = peerKind(peer)}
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
          style="background-color: oklch(0.55 0.15 {peer.hue});"
        >
          {#if kind === "ipad"}
            <Tablet class="size-2.5 shrink-0 text-white" />
          {:else if kind === "desktop"}
            <Laptop class="size-2.5 shrink-0 text-white" />
          {:else if kind === "agent"}
            <Cpu class="size-2.5 shrink-0 text-white" />
          {:else if kind === "guest"}
            <User class="size-2.5 shrink-0 text-white" />
          {:else}
            <Globe class="size-2.5 shrink-0 text-white" />
          {/if}
          <span>{peer.display_name}</span>
        </span>
      </div>
    {/if}
  {/each}
</div>
