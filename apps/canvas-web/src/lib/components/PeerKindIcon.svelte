<script lang="ts">
  import { Cpu, Globe, Laptop, Tablet, User } from "@lucide/svelte";
  import type { ClientKind } from "#lib/wasm/bridge";

  interface Props {
    kind: ClientKind;
    class?: string;
  }

  const { kind, class: className = "size-3 shrink-0" }: Props = $props();
</script>

{#if kind === "ipad"}
  <Tablet class={className} aria-hidden="true" />
{:else if kind === "desktop"}
  <Laptop class={className} aria-hidden="true" />
{:else if kind === "agent"}
  <Cpu class={className} aria-hidden="true" />
{:else if kind === "guest"}
  <User class={className} aria-hidden="true" />
{:else}
  <Globe class={className} aria-hidden="true" />
{/if}
