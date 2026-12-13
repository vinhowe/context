<script lang="ts">
  // Leaf-protected hierarchical path (`… / parent / leaf`): grandparents collapse to `…`,
  // and the muted ancestor trail yields width first so the target leaf stays visible.
  // Shares `.path-elide` layout rules in app.css with HTML/CodeMirror `.ref-chip` widgets.
  import { Tooltip } from "@context/ui";
  import { compactTrailLabel, formatQualifiedTitle } from "./outlinepath";

  const {
    trail = [],
    leaf,
    class: className = "",
    tooltip = true,
  }: {
    trail?: readonly string[];
    leaf: string;
    class?: string;
    /** Show a styled tooltip with the full unelided path when grandparents are collapsed. */
    tooltip?: boolean;
  } = $props();

  const trailText = $derived(compactTrailLabel(trail));
  const fullPath = $derived(trail.length > 1 ? formatQualifiedTitle({ trail, leaf }) : null);
</script>

{#snippet elided()}
  <span class="path-elide {tooltip && fullPath ? '' : className}" aria-label={fullPath ?? undefined}>
    <span class="path-trail">
      <span class="path-trail-text">{trailText}</span><span class="path-sep" aria-hidden="true"> / </span>
    </span><span class="path-leaf">{leaf}</span>
  </span>
{/snippet}

{#if !trailText}
  <span class="min-w-0 truncate {className}">{leaf}</span>
{:else if tooltip && fullPath}
  <Tooltip label={fullPath} side="top" class="inline-flex min-w-0 max-w-full {className}">
    {@render elided()}
  </Tooltip>
{:else}
  {@render elided()}
{/if}
