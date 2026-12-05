<script lang="ts">
  import type { Action } from "svelte/action";
  import { untrack } from "svelte";
  import { isFocusWithinEditorScope } from "#lib/canvas-viewport-bounds";
  import { mountInlineVimEditor, stripInlineNewlines } from "#lib/inline-title-cm";
  import type { VimSubMode } from "#lib/live-preview";
  import { isCoarsePrimaryPointer } from "#lib/selection-overlay";

  interface Props {
    initialValue: string;
    vimMode?: boolean;
    placeholder?: string | undefined;
    ariaLabel?: string | undefined;
    class?: string;
    style?: string | undefined;
    onCommit: (value: string) => void;
    onCancel: () => void;
    onVimSubModeChange?: ((mode: VimSubMode | null) => void) | undefined;
    [attr: `data-${string}`]: string | boolean | undefined;
  }

  const {
    initialValue,
    vimMode = false,
    placeholder,
    ariaLabel,
    class: className = "",
    style,
    onCommit,
    onCancel,
    onVimSubModeChange,
    ...dataAttrs
  }: Props = $props();

  let draft = $state(untrack(() => stripInlineNewlines(initialValue)));
  let settled = false;
  let hostEl: HTMLElement | undefined = $state();
  const useCmVim = $derived(vimMode && !isCoarsePrimaryPointer());

  function commit(value: string): void {
    if (settled) return;
    settled = true;
    onCommit(value);
  }

  function cancel(): void {
    if (settled) return;
    settled = true;
    onCancel();
  }

  function handlePlainKeyDown(e: KeyboardEvent): void {
    if (e.isComposing) return;
    if (e.key === "Enter") {
      e.preventDefault();
      commit(draft);
    } else if (e.key === "Escape") {
      e.preventDefault();
      cancel();
    }
  }

  function handleFocusOut(e: FocusEvent): void {
    if (isFocusWithinEditorScope(hostEl, e.relatedTarget)) return;
    commit(draft);
  }

  const focusAndSelect: Action<HTMLInputElement> = (node) => {
    queueMicrotask(() => {
      node.focus();
      node.select();
    });
  };

  const mountVim: Action<HTMLDivElement> = (node) => {
    const mounted = mountInlineVimEditor(node, {
      initialValue: draft,
      placeholder,
      onDocChange: (next) => {
        draft = next;
      },
      onCommit: commit,
      onCancel: cancel,
      onVimSubModeChange,
    });
    return { destroy: mounted.destroy };
  };
</script>

{#if useCmVim}
  <div
    bind:this={hostEl}
    {...dataAttrs}
    aria-label={ariaLabel}
    use:mountVim
    class="inline-flex items-center {className}"
    {style}
    onfocusout={handleFocusOut}
  ></div>
{:else}
  <input
    bind:this={hostEl}
    {...dataAttrs}
    type="text"
    aria-label={ariaLabel}
    {placeholder}
    bind:value={draft}
    use:focusAndSelect
    class={className}
    {style}
    onkeydown={handlePlainKeyDown}
    onfocusout={handleFocusOut}
  />
{/if}
