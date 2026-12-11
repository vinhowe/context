<script lang="ts">
  import { cn } from "@context/ui";

  import { nav } from "../keys/nav.svelte";
  import type { Text as Shown } from "../lib/copy";
  import Text from "./Text.svelte";

  const {
    value = "",
    label,
    type = "text",
    placeholder,
    disabled = false,
    class: className = "",
    onInput,
  }: {
    value?: string;
    label?: string | Shown;
    type?: "text" | "password" | "url";
    placeholder?: string | undefined;
    disabled?: boolean;
    class?: string;
    onInput: (next: string) => void;
  } = $props();

  function onKeydown(event: KeyboardEvent): void {
    if (event.key !== "Escape") return;
    event.preventDefault();
    (event.currentTarget as HTMLInputElement).blur();
    nav.leaveEditor();
  }
</script>

{#snippet inputEl()}
  <input
    {type}
    autocomplete="off"
    autocorrect="off"
    autocapitalize="off"
    spellcheck={false}
    {disabled}
    {placeholder}
    {value}
    oninput={(event) => onInput(event.currentTarget.value)}
    onkeydown={onKeydown}
    class={cn(
      "h-7 rounded-control border bg-background px-2 font-mono text-xs text-foreground placeholder:text-muted-foreground focus:outline-2 focus:outline-ring",
      className,
    )}
  />
{/snippet}

{#if label !== undefined}
  <label class="flex flex-col gap-1 text-2xs text-muted-foreground">
    <span>
      {#if typeof label === "string"}{label}{:else}<Text text={label} />{/if}
    </span>
    {@render inputEl()}
  </label>
{:else}
  {@render inputEl()}
{/if}
