<script lang="ts">
  // A row being written in place (o / O: newrow.ts), drawn as a row: its bullet, and the editor
  // where its text will be, at its sibling's depth.
  import { cancelEdit } from "./edit";
  import type { VimMode } from "./editor";
  import { INDENT } from "./indent";
  import { keepNew } from "./newrow";
  import { ui } from "./ui.svelte";
  import Bullet from "./Bullet.svelte";
  import Editor from "./Editor.svelte";

  const { depth, onmode }: { depth: number; onmode: (m: VimMode) => void } = $props();
</script>

<div data-new-row class="flex items-baseline rounded-sm py-0.5 pr-1.5 pl-0.5">
  <div class="flex min-w-0 flex-1 gap-1" style:padding-left="{depth * INDENT}px">
    <Bullet folded={false} mark="focused" />
    <div class="min-w-0 flex-1">
      <Editor
        bind:this={ui.editor}
        doc=""
        insert="end"
        onsave={(text: string) => void keepNew(text, false)}
        onnext={(text: string) => void keepNew(text, true)}
        oncancel={cancelEdit}
        {onmode}
      />
    </div>
  </div>
</div>
