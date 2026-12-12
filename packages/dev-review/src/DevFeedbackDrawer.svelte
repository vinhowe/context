<script lang="ts">
  import { assetMimeType, isVideoAssetExt } from "@context/issues/core";
  import { Icon, Tooltip } from "@context/ui";
  import { onDestroy, onMount } from "svelte";
  import Copy from "./Copy.svelte";
  import { copyText } from "./copy-ref.ts";
  import { getCopyStore } from "./copy-store.svelte";
  import { devFeedback, quickDraft } from "./feedback.svelte";
  import { bakePendingShots, readImageFiles } from "./pending-shots.ts";
  import { overlayShortcutLabel } from "./shortcuts.ts";
  import type { NormBox, ShotMode } from "./shot-annotate.ts";
  import ShotPreview from "./ShotPreview.svelte";
  import { cycleContainerTab, issueIntent, readPastedImages } from "./transport.ts";
  import { DEV_BTN } from "./ui-classes.ts";
  import { formatVideoDuration } from "./video-recorder.ts";

  const keyI = overlayShortcutLabel("I");
  const copyStore = getCopyStore();
  const closeDrawerLabel = $derived(copyText(copyStore, "dev.drawer.close_label").text);
  const dismissIssueLabel = $derived(copyText(copyStore, "dev.drawer.dismiss_issue").text);
  const quickPlaceholder = $derived(copyText(copyStore, "dev.quick_issue.placeholder").text);
  const stripLabel = $derived(copyText(copyStore, "dev.shot.strip_label").text);
  const activeShot = $derived(quickDraft.activeShot);

  let saving = $state(false);
  let formEl: HTMLFormElement | undefined = $state();
  let inputEl: HTMLInputElement | undefined = $state();
  let fileInputEl: HTMLInputElement | undefined = $state();

  interface CachedThumb {
    readonly bytes: Uint8Array;
    readonly url: string;
  }

  let thumbCache: Record<string, CachedThumb> = {};
  let thumbUrls = $state<Record<string, string>>({});

  // invariant-ignore: no-unreasoned-effect -- syncs browser ObjectURL cache lifecycle with quickDraft.shots
  $effect(() => {
    const nextCache: Record<string, CachedThumb> = {};
    const nextUrls: Record<string, string> = {};
    for (const shot of quickDraft.shots) {
      if (isVideoAssetExt(shot.image.ext)) continue;
      const existing = thumbCache[shot.id];
      if (existing?.bytes === shot.image.bytes) {
        nextCache[shot.id] = existing;
        nextUrls[shot.id] = existing.url;
        continue;
      }
      const mime = assetMimeType(shot.image.ext);
      const url = URL.createObjectURL(new Blob([new Uint8Array(shot.image.bytes)], { type: mime }));
      nextCache[shot.id] = { bytes: shot.image.bytes, url };
      nextUrls[shot.id] = url;
    }
    for (const [id, entry] of Object.entries(thumbCache)) {
      if (nextCache[id]?.url !== entry.url) URL.revokeObjectURL(entry.url);
    }
    thumbCache = nextCache;
    thumbUrls = nextUrls;
  });

  onDestroy(() => {
    for (const entry of Object.values(thumbCache)) URL.revokeObjectURL(entry.url);
    thumbCache = {};
  });

  onMount(() => {
    inputEl?.focus();
  });

  async function onPaste(e: ClipboardEvent): Promise<void> {
    const pasted = await readPastedImages(e);
    if (pasted.length > 0) {
      quickDraft.cancelReplace();
      quickDraft.appendMany(pasted);
    }
  }

  async function onFilesPicked(e: Event): Promise<void> {
    const input = e.currentTarget as HTMLInputElement;
    if (!input.files?.length) return;
    const picked = await readImageFiles(input.files);
    input.value = "";
    if (picked.length > 0) quickDraft.appendMany(picked);
  }

  async function addWindowShot(): Promise<void> {
    quickDraft.cancelReplace();
    if (!devFeedback.canCapture) {
      fileInputEl?.click();
      return;
    }
    const shot = await devFeedback.captureScreenshot();
    if (shot) quickDraft.append(shot);
  }

  function addRegionShot(): void {
    quickDraft.cancelReplace();
    devFeedback.startRegionCapture("screenshot", true);
  }

  function addVideoShot(): void {
    quickDraft.cancelReplace();
    devFeedback.startRegionCapture("video", true);
  }

  async function replaceActiveShot(): Promise<void> {
    const current = quickDraft.activeShot;
    if (!current) return;
    if (isVideoAssetExt(current.image.ext)) {
      if (!devFeedback.canCaptureVideo) return;
      quickDraft.beginReplace(current.id);
      devFeedback.startRegionCapture("video", true);
      return;
    }
    if (!devFeedback.canCapture) {
      quickDraft.beginReplace(current.id);
      fileInputEl?.click();
      return;
    }
    const shot = await devFeedback.captureScreenshot();
    if (shot) quickDraft.replaceImage(current.id, shot);
  }

  async function submitQuick(): Promise<void> {
    if (!quickDraft.note.trim() || saving) return;
    saving = true;
    try {
      const baked = await bakePendingShots(quickDraft.shots);
      await devFeedback.addQuickIssue(quickDraft.note, {
        later: quickDraft.later,
        ...(baked.length > 0 ? { images: baked } : {}),
      });
      quickDraft.reset();
    } finally {
      saving = false;
    }
  }

  function onKeydown(e: KeyboardEvent): void {
    if (e.key === "Escape") {
      e.preventDefault();
      devFeedback.drawerOpen = false;
    } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      void submitQuick();
    } else if (e.key === "Tab") {
      cycleContainerTab(e, formEl);
    }
  }

  // invariant-ignore: no-unreasoned-effect -- attaches keydown handler to form DOM element without a11y warning
  $effect(() => {
    const form = formEl;
    if (!form) return;
    form.addEventListener("keydown", onKeydown);
    return () => form.removeEventListener("keydown", onKeydown);
  });
</script>

<div
  data-dev-overlay="true"
  class="fixed right-2 bottom-14 z-94 flex max-h-[calc(100dvh-4rem)] w-[min(380px,calc(100vw-16px))] flex-col overflow-y-auto rounded-popover border border-border bg-popover/95 p-3 font-sans text-popover-foreground shadow-xl backdrop-blur-md"
>
  <div class="mb-2 flex shrink-0 items-center justify-between gap-1.5 text-xs font-medium">
    <span><Copy id="dev.drawer.issues_count" params={{ count: devFeedback.openPins.length }} /></span>
    <div class="flex items-center gap-1.5">
      {#if devFeedback.canOpenTracker}
        <button
          type="button"
          class="h-6 cursor-pointer rounded-control border border-border bg-transparent px-2 text-2xs text-muted-foreground hover:bg-accent hover:text-accent-foreground"
          onclick={() => {
            devFeedback.drawerOpen = false;
            devFeedback.openTracker();
          }}
        >
          <Copy id="dev.build.tracker" />
        </button>
      {/if}
      <button
        type="button"
        aria-label={closeDrawerLabel}
        class="inline-flex size-6 cursor-pointer items-center justify-center rounded-control text-muted-foreground hover:bg-accent hover:text-accent-foreground"
        onclick={() => {
          devFeedback.drawerOpen = false;
        }}
      >
        <Icon name="x" size={14} strokeWidth={1.6} />
      </button>
    </div>
  </div>

  <form
    bind:this={formEl}
    class="mb-2.5 flex flex-col gap-1.5"
    onsubmit={(e) => {
      e.preventDefault();
      void submitQuick();
    }}
    onpaste={(e) => {
      if (e.target !== inputEl) void onPaste(e);
    }}
  >
    <input
      bind:this={inputEl}
      type="text"
      placeholder={quickPlaceholder}
      class="h-7.5 w-full rounded-control border border-input bg-background px-2 text-xs text-foreground placeholder:text-muted-foreground outline-none focus:border-ring"
      bind:value={quickDraft.note}
      onpaste={(e) => void onPaste(e)}
    />
    <input
      bind:this={fileInputEl}
      type="file"
      accept="image/*"
      multiple
      class="hidden"
      tabindex={-1}
      aria-hidden="true"
      onchange={(e) => void onFilesPicked(e)}
      oncancel={() => quickDraft.cancelReplace()}
    />
    {#if quickDraft.count > 0 && activeShot}
      <div class="flex flex-col gap-1" data-shot-strip="true">
        <div class="flex items-center justify-between gap-2 text-3xs">
          <span class="font-semibold text-foreground tabular-nums">
            {quickDraft.shots.length}
            {quickDraft.shots.length === 1 ? "shot" : "shots"}
          </span>
          <span class="text-muted-foreground"><Copy id="dev.shot.paste_more" /></span>
        </div>
        <div class="flex items-center gap-1.5 overflow-x-auto px-px py-0.5" role="listbox" aria-label={stripLabel}>
          {#each quickDraft.shots as shot, idx (shot.id)}
            {@const isActive = shot.id === activeShot.id}
            {@const isVideo = isVideoAssetExt(shot.image.ext)}
            <div
              class="relative h-9.5 w-14 shrink-0 overflow-hidden rounded-control border-[1.5px] bg-muted {isActive
                ? 'border-primary ring-1 ring-primary/35'
                : 'border-border'}"
              data-shot-thumb={shot.id}
            >
              <button
                type="button"
                role="option"
                aria-selected={isActive}
                aria-label="Select shot {idx + 1}"
                class="flex size-full cursor-pointer items-center justify-center bg-transparent p-0 text-foreground"
                onclick={() => quickDraft.select(shot.id)}
              >
                {#if isVideo}
                  <span class="flex flex-col items-center justify-center gap-px text-destructive">
                    <Icon name="video" size={14} />
                    {#if shot.image.durationMs !== undefined}
                      <span class="text-3xs text-muted-foreground tabular-nums">
                        {formatVideoDuration(shot.image.durationMs)}
                      </span>
                    {/if}
                  </span>
                {:else if thumbUrls[shot.id]}
                  <img
                    src={thumbUrls[shot.id]}
                    alt="Shot {idx + 1}"
                    class="block size-full object-cover"
                    draggable="false"
                  />
                {/if}
                <span
                  class="pointer-events-none absolute bottom-0.5 left-1 inline-flex h-3.5 items-center gap-0.5 rounded-sm bg-popover/85 px-1 text-3xs font-semibold text-popover-foreground tabular-nums"
                >
                  {idx + 1}
                  {#if shot.boxes.length > 0}
                    <span class="size-1.5 rounded-full bg-warning" aria-hidden="true"></span>
                  {/if}
                </span>
              </button>
              <Tooltip label="Remove shot {idx + 1}" side="top" class="absolute top-0.5 right-0.5">
                <button
                  type="button"
                  class="inline-flex size-4 cursor-pointer items-center justify-center rounded-full bg-popover/85 p-0 text-muted-foreground hover:bg-destructive hover:text-destructive-foreground"
                  aria-label="Remove shot {idx + 1}"
                  onclick={(e) => {
                    e.stopPropagation();
                    quickDraft.remove(shot.id);
                  }}
                >
                  <Icon name="x" size={10} />
                </button>
              </Tooltip>
            </div>
          {/each}
          <Tooltip
            label={devFeedback.canCapture ? "Capture another screenshot (or paste)" : "Attach another image (or paste)"}
            shortcut="⌘V"
            side="top"
          >
            <button
              type="button"
              class="inline-flex h-9.5 w-12.5 shrink-0 cursor-pointer flex-col items-center justify-center gap-px rounded-control border border-dashed border-border bg-muted/60 p-0 text-3xs font-medium text-muted-foreground hover:border-ring hover:bg-accent hover:text-accent-foreground"
              data-shot-add="true"
              onclick={() => void addWindowShot()}
            >
              <Icon name="plus" size={13} />
              <Copy id="dev.shot.add" />
            </button>
          </Tooltip>
        </div>
      </div>
      <ShotPreview
        image={activeShot.image}
        boxes={activeShot.boxes}
        mode={activeShot.mode}
        onBoxesChange={(next: NormBox[]) => quickDraft.setBoxes(activeShot.id, next)}
        onModeChange={(next: ShotMode) => quickDraft.setMode(activeShot.id, next)}
        onRemove={() => quickDraft.remove(activeShot.id)}
        onReplace={devFeedback.canCapture || !isVideoAssetExt(activeShot.image.ext)
          ? () => void replaceActiveShot()
          : undefined}
      />
    {/if}
    <div class="flex items-center gap-1">
      {#if devFeedback.canCapture}
        <Tooltip
          label={quickDraft.count > 0 ? "Capture and attach another screenshot" : "Capture a screenshot of this window"}
          side="top"
        >
          <button type="button" class={DEV_BTN.sm} data-add-shot-btn="true" onclick={() => void addWindowShot()}>
            <Icon
              name={quickDraft.count > 0 ? "plus" : "camera"}
              size={12}
              strokeWidth={quickDraft.count > 0 ? 2.2 : 1.75}
            />
            <span>{quickDraft.count > 0 ? "Add shot" : "Shot"}</span>
          </button>
        </Tooltip>
        <Tooltip label="Drag a region on the page to attach a highlighted screenshot" side="top">
          <button type="button" class={DEV_BTN.sm} data-add-region-btn="true" onclick={addRegionShot}>
            <Icon name="scan" size={12} />
            <Copy id="dev.capture.region" />
          </button>
        </Tooltip>
      {:else}
        <Tooltip label="Attach image files (or paste)" shortcut="⌘V" side="top">
          <button type="button" class={DEV_BTN.sm} data-add-shot-btn="true" onclick={() => fileInputEl?.click()}>
            <Icon name="plus" size={12} />
            <span>{quickDraft.count > 0 ? "Add image" : "Image"}</span>
          </button>
        </Tooltip>
      {/if}
      {#if devFeedback.canCaptureVideo}
        <Tooltip label="Record a short cropped video of an area" side="top">
          <button type="button" class={DEV_BTN.sm} onclick={addVideoShot}>
            <Icon name="video" size={12} />
            <Copy id="dev.capture.video" />
          </button>
        </Tooltip>
      {/if}
      <span class="flex-1"></span>
      <button
        type="button"
        aria-pressed={quickDraft.later}
        class={DEV_BTN.smToggle(quickDraft.later)}
        onclick={() => (quickDraft.later = !quickDraft.later)}
      >
        <Copy id="dev.issue.later" />
      </button>
      <button type="submit" disabled={saving || !quickDraft.note.trim()} class={DEV_BTN.smPrimary}>
        {quickDraft.later ? "Park" : "Add"}
      </button>
    </div>
  </form>

  {#if devFeedback.openPins.length === 0}
    <p class="m-0 py-3 text-center text-xs text-muted-foreground">
      <Copy id="dev.drawer.empty_hint" params={{ shortcut: keyI }} />
    </p>
  {:else}
    <ul class="m-0 flex max-h-64 min-h-0 flex-1 list-none flex-col gap-1.5 overflow-y-auto p-0">
      {#each devFeedback.openPins as pin (pin.id)}
        {@const loc = pin.context?.svelteLoc ?? pin.context?.selector}
        <li class="flex items-start justify-between gap-2 rounded-panel border border-border bg-muted/50 p-2 text-xs">
          <div class="min-w-0">
            <span class="rounded-sm bg-muted px-1.5 py-0.5 font-mono text-3xs uppercase text-warning">
              {pin.status === "later" ? "later" : issueIntent(pin)}
            </span>
            {#if devFeedback.canOpenTracker}
              <button
                type="button"
                class="ml-1.5 cursor-pointer bg-transparent p-0 font-mono text-3xs text-info hover:underline"
                onclick={() => {
                  devFeedback.drawerOpen = false;
                  devFeedback.openTracker(pin.id);
                }}
              >
                {pin.id}
              </button>
            {/if}
            {#if loc}
              <span class="ml-1.5 font-mono text-3xs text-muted-foreground">{loc}</span>
            {/if}
            {#if pin.attachments.length}
              <span class="ml-1.5 font-mono text-3xs text-muted-foreground">
                <Copy id="dev.drawer.attached_count" params={{ count: pin.attachments.length }} />
              </span>
            {/if}
            <p class="mt-1 mb-0 text-foreground">{pin.title}</p>
          </div>
          <button
            type="button"
            aria-label={dismissIssueLabel}
            class="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-destructive"
            onclick={() => void devFeedback.deletePin(pin.id)}
          >
            <Icon name="x" size={13} strokeWidth={1.8} />
          </button>
        </li>
      {/each}
    </ul>
  {/if}
</div>
