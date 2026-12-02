<script lang="ts">
  import HeaderNavControls from "./HeaderNavControls.svelte";

  const {
    onExit,
  }: {
    onExit?: (() => void) | undefined;
  } = $props();
</script>

<header class="drag-region topbar-leading-inset flex h-(--topbar-height) shrink-0 items-center border-b pr-2">
  <HeaderNavControls expandSearch {onExit} />
</header>
