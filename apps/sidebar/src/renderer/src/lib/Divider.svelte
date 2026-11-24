<script lang="ts">
  // Where a day or a sitting starts, centered between the log's lines: the day (when it's a new
  // one) and the time. Between dividers, the order says enough.
  import { clock, dayLabel } from "./time";

  /** ISO times: `day` names its day; `time` gives the clock time (a thread row starting a day
   *  has none: it sits where the thread was made). */
  const { day, time }: { day?: string; time?: string } = $props();
</script>

<div class="flex items-center justify-center gap-1.5 px-2 pt-1 pb-0.5 text-[0.625rem] text-muted-foreground/70">
  {#if day}<span class="font-plain font-medium tracking-wide uppercase">{dayLabel(day)}</span>{/if}
  {#if time}<span class="font-plain tabular-nums">{clock(time)}</span>{/if}
</div>
