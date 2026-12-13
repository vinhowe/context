<script lang="ts">
  import { SvelteMap, SvelteSet } from "svelte/reactivity";

  import { copy, plain } from "../lib/copy";
  import { issueAssetUrl } from "../lib/issueAttachments";
  import { ISSUE_REF_PREFIX_RE } from "../lib/issueRefs";
  import { openIssueRef } from "../lib/issues-actions";
  import { issuesStore } from "../lib/issues.svelte";
  import { applyLinkIcons } from "../lib/linkMeta";
  import { extractMarkdownWorkspaceImages, renderMarkdown, type ResolvedMarkdownImage } from "../lib/markdown";
  import { assetUrlState, type EnvironmentId, type ThreadId } from "../lib/t3";
  import { cn } from "@context/ui";
  import ImageLightbox, { type LightboxItem } from "./ImageLightbox.svelte";

  const {
    source,
    environmentId,
    threadId,
    workspaceRoot = null,
    streaming = false,
    class: className = "",
  }: {
    source: string;
    environmentId?: EnvironmentId | undefined;
    threadId?: ThreadId | undefined;
    workspaceRoot?: string | null | undefined;
    streaming?: boolean | undefined;
    class?: string | undefined;
  } = $props();

  const failedUrls = new SvelteSet<string>();
  let container: HTMLElement | undefined = $state();
  let lightbox = $state<{ readonly items: readonly LightboxItem[]; readonly index: number } | null>(null);

  const workspaceImages = $derived(
    environmentId && threadId ? extractMarkdownWorkspaceImages(source, workspaceRoot) : [],
  );
  const resolvedImages = $derived.by(() => {
    const entries = new SvelteMap<string, ResolvedMarkdownImage>();
    if (!environmentId || !threadId) return entries;
    for (const img of workspaceImages) {
      const resource = img.relative
        ? ({ _tag: "media-file", threadId, path: img.path, hostOnly: true } as const)
        : ({ _tag: "media-file", threadId, path: img.path } as const);
      entries.set(img.key, assetUrlState(environmentId, resource));
    }
    return entries;
  });

  const labels = $derived({
    loading: plain(copy("agents.item.image_loading")),
    unavailable: plain(copy("agents.item.image_unavailable")),
  });

  const hasIssueRefs = $derived(ISSUE_REF_PREFIX_RE.test(source));
  const hasAssetUris = $derived(source.includes("asset:"));
  const assetBaseUrl = $derived(hasAssetUris ? issuesStore.baseUrl : null);
  const issuesById = $derived(hasIssueRefs ? issuesStore.byId : null);
  const html = $derived(
    renderMarkdown(source, {
      workspaceRoot,
      resolveImage: (key) => resolvedImages.get(key),
      resolveAssetUrl: assetBaseUrl ? (address) => issueAssetUrl(address, assetBaseUrl) : undefined,
      resolveIssue: issuesById ? (id) => issuesById.get(id) : undefined,
      isFailedUrl: (url) => failedUrls.has(url),
      labels,
    }),
  );

  // `error` events on <img> do not bubble, so listen in capture phase to swap broken images cleanly.
  $effect(() => {
    const el = container;
    if (!el) return;
    const onError = (event: Event) => {
      const target = event.target;
      if (!(target instanceof HTMLImageElement)) return;
      const src = target.getAttribute("src");
      if (src) failedUrls.add(src);
    };
    el.addEventListener("error", onError, true);
    return () => el.removeEventListener("error", onError, true);
  });

  $effect(() => {
    const el = container;
    if (!el || !html) return;
    applyLinkIcons(el);
  });

  function clickedIssueRef(target: EventTarget | null): string | null {
    if (!(target instanceof Element)) return null;
    return target.closest<HTMLElement>("[data-issue-ref]")?.getAttribute("data-issue-ref") ?? null;
  }

  function handleClick(event: MouseEvent): void {
    const refId = clickedIssueRef(event.target);
    if (refId) {
      event.preventDefault();
      openIssueRef(refId);
      return;
    }
    const target = event.target;
    if (!(target instanceof HTMLImageElement) || target.closest("a")) return;
    const src = target.getAttribute("data-lightbox-src") ?? target.currentSrc;
    if (!src || !container) return;
    event.preventDefault();
    const imgs = [...container.querySelectorAll<HTMLImageElement>("img[data-lightbox-src]")];
    const items: LightboxItem[] = imgs.map((img) => {
      const alt = img.getAttribute("data-lightbox-alt") ?? "";
      return {
        src: img.getAttribute("data-lightbox-src") ?? img.currentSrc,
        label: alt.length > 0 ? alt : "Image",
      };
    });
    const index = Math.max(0, imgs.indexOf(target));
    lightbox = { items: items.length > 0 ? items : [{ src, label: target.alt || "Image" }], index };
  }
</script>

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions (delegated click opens lightbox for images inside rendered markdown prose) -->
<!-- design-ignore: web/no-clickable-div -- delegated click handler opens lightbox for images inside rendered markdown prose -->
<div class={cn("prose", className)} bind:this={container} onclick={handleClick}>
  <!-- eslint-disable-next-line svelte/no-at-html-tags -- sanitized in lib/markdown.ts -->
  {@html html}
  {#if streaming}
    <span class="inline-block h-3.5 w-1.5 animate-pulse motion-reduce:animate-none bg-foreground align-text-bottom"
    ></span>
  {/if}
</div>

{#if lightbox}
  <ImageLightbox
    items={lightbox.items}
    index={lightbox.index}
    onSelect={(next: number) => {
      if (lightbox) lightbox = { ...lightbox, index: next };
    }}
    onClose={() => (lightbox = null)}
  />
{/if}
