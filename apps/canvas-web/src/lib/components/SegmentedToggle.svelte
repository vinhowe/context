<script lang="ts" module>
  import type { IconName } from "@context/ui";

  export interface SegmentedOption<V> {
    value: V;
    copyId?: string;
    label?: string;
    icon?: IconName;
  }
</script>

<script lang="ts" generics="T extends string | number | boolean">
  import { Copy } from "@context/dev-review";
  import { Button, Icon } from "@context/ui";

  interface Props {
    value: T;
    options: readonly SegmentedOption<T>[];
    onChange: (value: T) => void;
    buttonClass?: string;
  }

  const { value, options, onChange, buttonClass = "px-2" }: Props = $props();
</script>

<div class="inline-flex rounded-panel border border-border bg-background p-1">
  {#each options as opt (opt.value)}
    <Button
      variant={value === opt.value ? "default" : "ghost"}
      class="h-6 text-xs {buttonClass}"
      onclick={() => onChange(opt.value)}
    >
      {#if opt.icon}
        <Icon name={opt.icon} class="size-3" />
      {/if}
      {#if opt.copyId}
        <Copy id={opt.copyId} />
      {:else if opt.label}
        <span>{opt.label}</span>
      {/if}
    </Button>
  {/each}
</div>
