<script lang="ts">
  import { watch } from "@context/ui";
  import {
    HTML_RENDER_COLUMN_WIDTH,
    HTML_RENDER_CONTAIN_SCROLL_FRAGMENT,
    htmlRenderFileName,
    htmlRenderFrameHeight,
    htmlRenderResult,
    htmlRenderThemeFragment,
    htmlRenderThemeMessage,
    readHtmlRenderContentHeight,
    readHtmlRenderImageRequest,
    readHtmlRenderLinkRequest,
    type HtmlRenderReference,
  } from "@t3tools/shared/htmlRender";
  import type { ThemeAppearance } from "@t3tools/shared/themePalettes";
  import { onMount, untrack } from "svelte";

  import { copy } from "../lib/copy";
  import { buildContextHtmlRenderTheme } from "../lib/dynamicTool";
  import { assetUrlState, type EnvironmentId } from "../lib/t3";
  import ImageLightbox from "./ImageLightbox.svelte";
  import Text from "./Text.svelte";

  interface FrameLightbox {
    readonly items: readonly { readonly src: string; readonly label: string }[];
    readonly index: number;
  }

  const {
    htmlRender,
    environmentId,
  }: {
    htmlRender: HtmlRenderReference;
    environmentId: EnvironmentId;
  } = $props();

  function readAppearance(): ThemeAppearance {
    if (typeof document === "undefined") return "dark";
    if (document.documentElement.classList.contains("dark")) return "dark";
    if (document.documentElement.classList.contains("light")) return "light";
    return typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: dark)").matches
      ? "dark"
      : "light";
  }

  let boxEl = $state<HTMLDivElement | null>(null);
  let frameEl = $state<HTMLIFrameElement | null>(null);
  let width = $state(HTML_RENDER_COLUMN_WIDTH);
  let contentHeight = $state<number | undefined>(undefined);
  let loaded = $state(false);
  let appearance = $state<ThemeAppearance>(readAppearance());
  let lightbox = $state<FrameLightbox | null>(null);

  function currentTheme(mode: ThemeAppearance) {
    if (typeof document === "undefined") return buildContextHtmlRenderTheme(mode);
    const styles = getComputedStyle(document.documentElement);
    return buildContextHtmlRenderTheme(mode, (name) => styles.getPropertyValue(name));
  }

  const theme = $derived(currentTheme(appearance));
  const height = $derived(htmlRenderFrameHeight(htmlRender, width, contentHeight));

  const urlState = $derived(
    assetUrlState(environmentId, {
      _tag: "attachment",
      attachmentId: htmlRender.attachmentId,
      fileName: htmlRenderFileName(htmlRender.title),
      mimeType: "text/html",
      disposition: "inline",
    }),
  );

  // Freeze the first signed URL for a given attachmentId so re-mints do not reload the page.
  let pinned = $state<{ readonly attachmentId: string; readonly src: string } | null>(null);
  watch(
    () => [htmlRender.attachmentId, urlState] as const,
    ([attachmentId, state]) => {
      if (untrack(() => pinned?.attachmentId) === attachmentId) return;
      if (state._tag !== "Success") return;
      const base = state.url.split("#", 1)[0] ?? state.url;
      const initialTheme = untrack(() => theme);
      pinned = {
        attachmentId,
        src: `${base}${htmlRenderThemeFragment(initialTheme)}${HTML_RENDER_CONTAIN_SCROLL_FRAGMENT}`,
      };
      loaded = false;
      contentHeight = undefined;
    },
  );

  const frameSrc = $derived(pinned?.attachmentId === htmlRender.attachmentId ? pinned.src : null);

  function postTheme(): void {
    frameEl?.contentWindow?.postMessage(htmlRenderThemeMessage(theme), "*");
  }

  watch(
    () => [theme, loaded] as const,
    ([nextTheme, isLoaded]) => {
      if (isLoaded) frameEl?.contentWindow?.postMessage(htmlRenderThemeMessage(nextTheme), "*");
    },
  );

  function handleFrameMessage(event: MessageEvent): void {
    const frame = frameEl;
    const frameWindow = frame?.contentWindow;
    if (!frameWindow || event.source !== frameWindow) return;
    const nextHeight = readHtmlRenderContentHeight(event.data);
    if (nextHeight !== undefined) {
      contentHeight = nextHeight;
      return;
    }
    if (document.activeElement !== frame || !navigator.userActivation.isActive) return;
    const linkReq = readHtmlRenderLinkRequest(event.data);
    if (linkReq !== undefined) {
      window.open(linkReq.url, "_blank", "noopener,noreferrer");
      frameWindow.postMessage(htmlRenderResult(linkReq.id), "*");
      return;
    }
    const imageReq = readHtmlRenderImageRequest(event.data);
    if (imageReq !== undefined) {
      lightbox = {
        items: imageReq.images.map((img) => ({ src: img.src, label: img.name })),
        index: imageReq.index,
      };
    }
  }

  onMount(() => {
    appearance = readAppearance();
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const syncAppearance = () => {
      appearance = readAppearance();
    };
    media.addEventListener("change", syncAppearance);
    const classObserver = new MutationObserver(syncAppearance);
    classObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });

    let resizeObserver: ResizeObserver | null = null;
    if (boxEl) {
      width = boxEl.clientWidth || HTML_RENDER_COLUMN_WIDTH;
      resizeObserver = new ResizeObserver(([entry]) => {
        if (entry?.contentRect.width) width = entry.contentRect.width;
      });
      resizeObserver.observe(boxEl);
    }

    window.addEventListener("message", handleFrameMessage);

    return () => {
      media.removeEventListener("change", syncAppearance);
      classObserver.disconnect();
      resizeObserver?.disconnect();
      window.removeEventListener("message", handleFrameMessage);
    };
  });
</script>

<div bind:this={boxEl} class="relative min-w-0" style:height={`${height}px`} data-html-render={htmlRender.attachmentId}>
  {#if frameSrc !== null}
    <iframe
      bind:this={frameEl}
      src={frameSrc}
      title={htmlRender.title}
      sandbox="allow-scripts allow-forms"
      allow="fullscreen"
      loading="lazy"
      data-key-scope="exclusive"
      class="block size-full border-0 scheme-light"
      style:color-scheme={loaded ? theme.appearance : undefined}
      onload={() => {
        loaded = true;
        postTheme();
      }}
    ></iframe>
  {:else if urlState._tag === "Failure"}
    <div
      class="flex h-full items-center justify-center rounded-panel border bg-card px-3 text-2xs text-muted-foreground"
    >
      {htmlRender.title}
    </div>
  {:else}
    <div
      class="flex h-full animate-pulse items-center justify-center rounded-panel border bg-muted/30 px-3 text-2xs text-muted-foreground motion-reduce:animate-none"
    >
      <Text text={copy("agents.item.loading_output")} />
    </div>
  {/if}
</div>

{#if lightbox !== null}
  <ImageLightbox
    items={lightbox.items}
    index={lightbox.index}
    onSelect={(next: number) => {
      if (lightbox) lightbox = { ...lightbox, index: next };
    }}
    onClose={() => {
      lightbox = null;
    }}
  />
{/if}
