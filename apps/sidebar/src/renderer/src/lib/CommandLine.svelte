<script lang="ts">
  // The : command line, in place of the mode line. It opens empty, with the keyboard; ↵ runs the
  // line (commands.ts), Esc (or ⌫ on an empty line) closes it.
  import { onMount } from "svelte";
  import { runCommand } from "./commands";
  import { closeOverlay, focusRoot, ui } from "./ui.svelte";

  let input = $state<HTMLInputElement>();
  let text = $state("");

  function onkeydown(e: KeyboardEvent): void {
    e.stopPropagation();
    if (e.key === "Enter") {
      e.preventDefault();
      ui.overlay = null;
      focusRoot();
      void runCommand(text);
    } else if (e.key === "Escape" || (e.key === "Backspace" && text === "")) {
      e.preventDefault();
      closeOverlay();
    }
  }

  onMount(() => input?.focus());
</script>

<span class="text-foreground">:</span>
<input
  bind:this={input}
  bind:value={text}
  {onkeydown}
  spellcheck="false"
  class="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none"
/>
