<script lang="ts">
  import { Icon, type IconName } from "@context/ui";
  import type { ClientKind } from "#lib/wasm/bridge";

  interface Props {
    kind: ClientKind;
    class?: string;
  }

  const ICON_BY_KIND: Readonly<Record<ClientKind, IconName>> = {
    ipad: "tablet",
    desktop: "laptop",
    agent: "cpu",
    guest: "user",
    web: "globe",
  };

  const { kind, class: className = "size-3 shrink-0" }: Props = $props();
  const iconName = $derived(ICON_BY_KIND[kind]);
</script>

<Icon name={iconName} class={className} aria-hidden="true" />
