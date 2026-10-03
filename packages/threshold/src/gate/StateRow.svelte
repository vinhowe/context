<script lang="ts">
  // The 1 (rough) – 5 (good) state tap, asked before and after.
  const { onTap }: { onTap: (n: number) => void } = $props();
</script>

<div class="mt-4 flex gap-2">
  {#each [1, 2, 3, 4, 5] as n (n)}
    <button class="flex-1 rounded-lg bg-zinc-800 py-3 text-lg hover:bg-zinc-700" onclick={() => onTap(n)}>
      {n}
    </button>
  {/each}
</div>
