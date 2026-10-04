<script lang="ts">
  // The : command line, in place of the mode line. It opens with the keyboard, empty or on a line
  // to edit (c and > start one, for the entry they were pressed on); ↵ runs the line
  // (commands.ts), Esc (or ⌫ on an empty line) closes it.
  import { onMount } from "svelte";
  import { runCommand } from "./commands";
  import { closeOverlay, focusRoot, ui } from "./ui.svelte";

  const opened = ui.overlay?.kind === "command" ? ui.overlay : undefined;
  let input = $state<HTMLInputElement>();
  let text = $state(opened?.text ?? "");

  function onkeydown(e: KeyboardEvent): void {
    e.stopPropagation();
    if (e.key === "Enter") {
      e.preventDefault();
      ui.overlay = null;
      focusRoot();
      void runCommand(text, opened?.entry);
    } else if (e.key === "Escape" || (e.key === "Backspace" && text === "")) {
      e.preventDefault();
      closeOverlay();
    }
  }

  onMount(() => {
    input?.focus();
    input?.setSelectionRange(text.length, text.length);
  });
</script>

<span class="text-foreground">:</span>
<input
  bind:this={input}
  bind:value={text}
  {onkeydown}
  spellcheck="false"
  class="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none"
/>
