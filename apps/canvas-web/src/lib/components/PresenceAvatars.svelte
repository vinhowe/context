<script lang="ts">
  import { Copy, copyText, getCopyStore } from "@context/dev-review";
  import { onDestroy } from "svelte";
  import { canvasTooltipGroup } from "#lib/canvas-tooltip-state";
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
  const groupPrefix = $props.id();
  let activeTooltipId = $state<string | null>(null);

  const unsubscribe = canvasTooltipGroup.subscribe((next) => {
    activeTooltipId = next;
  });

  onDestroy(() => {
    if (activeTooltipId?.startsWith(groupPrefix)) {
      canvasTooltipGroup.dismiss(activeTooltipId);
    }
    unsubscribe();
  });

  const partitioned = $derived(partitionPresencePeers(peers, MAX_VISIBLE_PRESENCE_AVATARS));
  const overflowTooltipId = $derived(`${groupPrefix}:overflow`);

  function tooltipIdFor(clientId: string): string {
    return `${groupPrefix}:peer:${clientId}`;
  }

  function handlePointerEnter(id: string, e: PointerEvent): void {
    if (e.pointerType === "touch") return;
    canvasTooltipGroup.enter(id);
  }

  function handlePointerLeave(id: string): void {
    canvasTooltipGroup.leave(id);
  }

  function handleFocusIn(id: string, e: FocusEvent): void {
    const target = e.target;
    if (target instanceof HTMLElement && target.matches(":focus-visible")) {
      canvasTooltipGroup.openImmediate(id);
    }
  }

  function handleFocusOut(id: string): void {
    canvasTooltipGroup.dismiss(id);
  }

  function handleToggleClick(id: string): void {
    if (activeTooltipId === id) {
      canvasTooltipGroup.dismiss(id);
    } else {
      canvasTooltipGroup.openImmediate(id);
    }
  }

  function handleKeyDown(id: string, e: KeyboardEvent): void {
    if (e.key === "Escape") {
      canvasTooltipGroup.dismiss(id);
    }
  }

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
      {@const tid = tooltipIdFor(peer.client_id)}
      {@const isOpen = activeTooltipId === tid}
      <!-- svelte-ignore a11y_no_static_element_interactions (wrapper tracks hover and focus on the avatar button to toggle its tooltip) -->
      <div
        class="relative inline-flex shrink-0"
        onpointerenter={(e) => handlePointerEnter(tid, e)}
        onpointerleave={() => handlePointerLeave(tid)}
        onfocusin={(e) => handleFocusIn(tid, e)}
        onfocusout={() => handleFocusOut(tid)}
        onkeydown={(e) => handleKeyDown(tid, e)}
      >
        <button
          type="button"
          data-presence-avatar={peer.client_id}
          aria-label={peerAriaLabel(peer)}
          aria-describedby={isOpen ? tid : undefined}
          class="inline-flex size-6 items-center justify-center rounded-full text-white ring-2 ring-surface transition-transform hover:z-10 hover:scale-105 focus-visible:z-10 focus-visible:outline-none focus-visible:ring-foreground"
          style:background-color={peerAvatarColor(peer.hue)}
          onclick={() => handleToggleClick(tid)}
        >
          {#if kind === "agent" || !initial}
            <PeerKindIcon {kind} class="size-3 shrink-0 text-white" />
          {:else}
            <span class="ui-trim text-[11px] leading-none font-semibold text-white">{initial}</span>
          {/if}
        </button>

        {#if isOpen}
          <div
            id={tid}
            role="tooltip"
            data-presence-tooltip={peer.client_id}
            class="ui-trim pointer-events-none absolute top-full left-1/2 z-50 mt-2 inline-flex min-h-[26px] -translate-x-1/2 items-center gap-1.5 whitespace-nowrap rounded-control bg-foreground px-2 py-1 text-xs leading-none font-medium text-background shadow-md select-none"
          >
            <span
              aria-hidden="true"
              class="absolute -top-[3px] left-1/2 size-1.5 -translate-x-1/2 rotate-45 bg-foreground"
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
        {/if}
      </div>
    {/each}

    {#if partitioned.overflow.length > 0}
      {@const isOverflowOpen = activeTooltipId === overflowTooltipId}
      {@const moreLabel = copyText(copyStore, "presence.more_peers", {
        params: { count: partitioned.overflow.length },
      }).text}
      <!-- svelte-ignore a11y_no_static_element_interactions (wrapper tracks hover and focus on the avatar button to toggle its tooltip) -->
      <div
        class="relative inline-flex shrink-0"
        onpointerenter={(e) => handlePointerEnter(overflowTooltipId, e)}
        onpointerleave={() => handlePointerLeave(overflowTooltipId)}
        onfocusin={(e) => handleFocusIn(overflowTooltipId, e)}
        onfocusout={() => handleFocusOut(overflowTooltipId)}
        onkeydown={(e) => handleKeyDown(overflowTooltipId, e)}
      >
        <button
          type="button"
          data-presence-overflow
          aria-label={moreLabel}
          aria-describedby={isOverflowOpen ? overflowTooltipId : undefined}
          class="ui-trim inline-flex size-6 items-center justify-center rounded-full bg-muted text-[10px] leading-none font-semibold tabular-nums text-foreground ring-2 ring-surface transition-transform hover:z-10 hover:scale-105 focus-visible:z-10 focus-visible:outline-none focus-visible:ring-foreground"
          onclick={() => handleToggleClick(overflowTooltipId)}
        >
          <span>+{partitioned.overflow.length}</span>
        </button>

        {#if isOverflowOpen}
          <div
            id={overflowTooltipId}
            role="tooltip"
            data-presence-overflow-tooltip
            class="pointer-events-none absolute top-full left-1/2 z-50 mt-2 flex -translate-x-1/2 flex-col gap-1 whitespace-nowrap rounded-control bg-foreground px-2.5 py-2 text-xs leading-none font-medium text-background shadow-md select-none"
          >
            <span
              aria-hidden="true"
              class="absolute -top-[3px] left-1/2 size-1.5 -translate-x-1/2 rotate-45 bg-foreground"
            ></span>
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
        {/if}
      </div>
    {/if}
  </div>
</div>
