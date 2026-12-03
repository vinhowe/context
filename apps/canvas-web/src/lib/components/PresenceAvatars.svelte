<script lang="ts">
  import { Copy, copyText, getCopyStore } from "@context/dev-review";
  import CanvasTooltip from "#lib/components/CanvasTooltip.svelte";
  import PeerKindIcon from "#lib/components/PeerKindIcon.svelte";
  import {
    MAX_VISIBLE_PRESENCE_AVATARS,
    partitionPresencePeers,
    peerAvatarColor,
    peerInitial,
    peerKindCopyId,
    resolvePeerKind,
    shouldShowPeerKindBadge,
  } from "#lib/presence-display";
  import type { PeerCursor } from "#lib/wasm/bridge";

  interface Props {
    peers: PeerCursor[];
  }

  const { peers }: Props = $props();

  const copyStore = getCopyStore();
  const partitioned = $derived(partitionPresencePeers(peers, MAX_VISIBLE_PRESENCE_AVATARS));

  function peerAriaLabel(peer: PeerCursor): string {
    const kindLabel = copyText(copyStore, peerKindCopyId(resolvePeerKind(peer))).text;
    return shouldShowPeerKindBadge(peer.display_name, kindLabel)
      ? `${peer.display_name}, ${kindLabel}`
      : peer.display_name;
  }
</script>

<div
  data-presence-cluster
  class="inline-flex h-7 items-center px-1"
  role="group"
  aria-label={copyText(copyStore, "presence.in_doc_heading").text}
>
  <div class="flex items-center -space-x-1.5">
    {#each partitioned.visible as peer (peer.client_id)}
      {@const kind = resolvePeerKind(peer)}
      {@const kindCopyId = peerKindCopyId(kind)}
      {@const kindLabel = copyText(copyStore, kindCopyId).text}
      {@const initial = peerInitial(peer.display_name)}
      <CanvasTooltip side="bottom" toggleOnClick>
        {#snippet content()}
          <span data-presence-tooltip={peer.client_id} class="contents">
            <PeerKindIcon {kind} class="size-3 shrink-0 opacity-80" />
            <span>{peer.display_name}</span>
            {#if shouldShowPeerKindBadge(peer.display_name, kindLabel)}
              <span
                class="ui-trim inline-flex h-[18px] items-center rounded-sm bg-background/15 px-1.5 text-[10px] leading-none font-medium text-background/85"
              >
                <Copy id={kindCopyId} />
              </span>
            {/if}
          </span>
        {/snippet}
        <button
          type="button"
          data-presence-avatar={peer.client_id}
          aria-label={peerAriaLabel(peer)}
          class="inline-flex size-6 items-center justify-center rounded-full text-white ring-2 ring-surface transition-transform hover:z-10 hover:scale-105 focus-visible:z-10 focus-visible:outline-none focus-visible:ring-foreground"
          style:background-color={peerAvatarColor(peer.hue)}
        >
          {#if kind === "agent" || !initial}
            <PeerKindIcon {kind} class="size-3 shrink-0 text-white" />
          {:else}
            <span class="ui-trim text-[11px] leading-none font-semibold text-white">{initial}</span>
          {/if}
        </button>
      </CanvasTooltip>
    {/each}

    {#if partitioned.overflow.length > 0}
      {@const moreLabel = copyText(copyStore, "presence.more_peers", {
        params: { count: partitioned.overflow.length },
      }).text}
      <CanvasTooltip side="bottom" toggleOnClick tooltipClass="flex-col items-start gap-1 py-2">
        {#snippet content()}
          <div data-presence-overflow-tooltip class="flex flex-col gap-1">
            {#each partitioned.overflow as peer (peer.client_id)}
              {@const kind = resolvePeerKind(peer)}
              {@const kindCopyId = peerKindCopyId(kind)}
              {@const kindLabel = copyText(copyStore, kindCopyId).text}
              <div class="ui-trim flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  class="size-2 shrink-0 rounded-full"
                  style:background-color={peerAvatarColor(peer.hue)}
                ></span>
                <PeerKindIcon {kind} class="size-3 shrink-0 opacity-80" />
                <span>{peer.display_name}</span>
                {#if shouldShowPeerKindBadge(peer.display_name, kindLabel)}
                  <span
                    class="ui-trim inline-flex h-[18px] items-center rounded-sm bg-background/15 px-1.5 text-[10px] leading-none font-medium text-background/85"
                  >
                    <Copy id={kindCopyId} />
                  </span>
                {/if}
              </div>
            {/each}
          </div>
        {/snippet}
        <button
          type="button"
          data-presence-overflow
          aria-label={moreLabel}
          class="ui-trim inline-flex size-6 items-center justify-center rounded-full bg-muted text-[10px] leading-none font-semibold tabular-nums text-foreground ring-2 ring-surface transition-transform hover:z-10 hover:scale-105 focus-visible:z-10 focus-visible:outline-none focus-visible:ring-foreground"
        >
          <span>+{partitioned.overflow.length}</span>
        </button>
      </CanvasTooltip>
    {/if}
  </div>
</div>
