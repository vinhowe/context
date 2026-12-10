<script lang="ts">
  import { Button } from "@context/ui";
  import {
    ANTIGRAVITY_AUTH_METHODS,
    type AntigravityAuthMethod,
    type EnvironmentId,
    type ProviderInstanceConfig,
    type ServerProvider,
  } from "@t3tools/contracts";

  import { nav } from "../keys/nav.svelte";
  import { copy, plain } from "../lib/copy";
  import { readAntigravityConfig, readBinaryPath, setupErrorText } from "../lib/providerSetup";
  import { updateProviderConfig } from "../lib/t3Providers";
  import Text from "./Text.svelte";

  const {
    environmentId,
    provider,
    existingConfig,
  }: {
    environmentId: EnvironmentId;
    provider: ServerProvider;
    existingConfig: ProviderInstanceConfig | undefined;
  } = $props();

  const isAntigravity = $derived(provider.driver === "antigravity");
  const initialAntigravity = $derived(readAntigravityConfig(existingConfig?.config));
  const initialBinaryPath = $derived(readBinaryPath(existingConfig?.config));

  let authMethod = $derived<AntigravityAuthMethod>(initialAntigravity.authMethod);
  let binaryPath = $derived(initialBinaryPath);
  let apiKey = $state("");
  let gcpProject = $derived(initialAntigravity.gcpProject);
  let gcpLocation = $derived(initialAntigravity.gcpLocation);
  let saving = $state(false);
  let error = $state<string | null>(null);
  let saved = $state(false);

  const needsApiKey = $derived(isAntigravity && (authMethod === "gemini-api-key" || authMethod === "agent-platform"));
  const needsGcp = $derived(isAntigravity && (authMethod === "oauth-business" || authMethod === "agent-platform"));
  const methodLabel = $derived(ANTIGRAVITY_AUTH_METHODS.find((m) => m.value === authMethod)?.label ?? authMethod);

  function pickAuthMethod(): void {
    nav.openPicker({
      title: copy("agents.providers.config_auth_method"),
      current: authMethod,
      items: ANTIGRAVITY_AUTH_METHODS.map((method) => ({ value: method.value, label: method.label })),
      onPick: (value) => {
        const matched = ANTIGRAVITY_AUTH_METHODS.find((m) => m.value === value);
        if (matched) authMethod = matched.value;
      },
    });
  }

  function buildConfigPatch(): Record<string, unknown> {
    const patch: Record<string, unknown> = { binaryPath: binaryPath.trim() };
    if (!isAntigravity) return patch;
    patch.authMethod = authMethod;
    if (needsApiKey && apiKey.trim()) patch.apiKey = apiKey.trim();
    if (needsGcp) {
      patch.gcpProject = gcpProject.trim() || undefined;
      patch.gcpLocation = gcpLocation.trim() || undefined;
    }
    return patch;
  }

  async function save(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    if (saving) return;
    saving = true;
    error = null;
    saved = false;
    try {
      await updateProviderConfig(environmentId, provider, buildConfigPatch());
      apiKey = "";
      saved = true;
      setTimeout(() => (saved = false), 1500);
    } catch (cause: unknown) {
      error = setupErrorText(cause);
    } finally {
      saving = false;
    }
  }

  function onInputKeydown(event: KeyboardEvent): void {
    if (event.key !== "Escape") return;
    event.preventDefault();
    (event.currentTarget as HTMLInputElement).blur();
    nav.leaveEditor();
  }
</script>

<form class="flex flex-col gap-2.5 bg-muted/20 px-3.5 py-2.5" onsubmit={(event) => void save(event)}>
  {#if isAntigravity}
    <div class="flex items-center justify-between gap-2">
      <span class="text-2xs text-muted-foreground"><Text text={copy("agents.providers.config_auth_method")} /></span>
      <Button type="button" size="sm" variant="outline" tabindex={-1} disabled={saving} onclick={pickAuthMethod}>
        {methodLabel}
      </Button>
    </div>

    {#if needsApiKey}
      <label class="flex flex-col gap-1 text-2xs text-muted-foreground">
        <span><Text text={copy("agents.providers.config_api_key")} /></span>
        <input
          type="password"
          autocomplete="off"
          spellcheck={false}
          disabled={saving}
          placeholder={plain(copy("agents.providers.config_optional"))}
          value={apiKey}
          oninput={(event) => (apiKey = event.currentTarget.value)}
          onkeydown={onInputKeydown}
          class="h-7 rounded-control border bg-background px-2 font-mono text-xs text-foreground placeholder:text-muted-foreground focus:outline-2 focus:outline-ring"
        />
      </label>
    {/if}

    {#if needsGcp}
      <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <label class="flex flex-col gap-1 text-2xs text-muted-foreground">
          <span><Text text={copy("agents.providers.config_gcp_project")} /></span>
          <input
            type="text"
            autocomplete="off"
            spellcheck={false}
            disabled={saving}
            placeholder={plain(copy("agents.providers.config_gcp_project_placeholder"))}
            value={gcpProject}
            oninput={(event) => (gcpProject = event.currentTarget.value)}
            onkeydown={onInputKeydown}
            class="h-7 rounded-control border bg-background px-2 font-mono text-xs text-foreground placeholder:text-muted-foreground focus:outline-2 focus:outline-ring"
          />
        </label>
        <label class="flex flex-col gap-1 text-2xs text-muted-foreground">
          <span><Text text={copy("agents.providers.config_gcp_location")} /></span>
          <input
            type="text"
            autocomplete="off"
            spellcheck={false}
            disabled={saving}
            placeholder={plain(copy("agents.providers.config_gcp_location_placeholder"))}
            value={gcpLocation}
            oninput={(event) => (gcpLocation = event.currentTarget.value)}
            onkeydown={onInputKeydown}
            class="h-7 rounded-control border bg-background px-2 font-mono text-xs text-foreground placeholder:text-muted-foreground focus:outline-2 focus:outline-ring"
          />
        </label>
      </div>
    {/if}
  {/if}

  <label class="flex flex-col gap-1 text-2xs text-muted-foreground">
    <span><Text text={copy("agents.providers.config_binary_path")} /></span>
    <input
      type="text"
      autocomplete="off"
      spellcheck={false}
      disabled={saving}
      placeholder={plain(copy("agents.providers.config_binary_placeholder"))}
      value={binaryPath}
      oninput={(event) => (binaryPath = event.currentTarget.value)}
      onkeydown={onInputKeydown}
      class="h-7 rounded-control border bg-background px-2 font-mono text-xs text-foreground placeholder:text-muted-foreground focus:outline-2 focus:outline-ring"
    />
  </label>

  {#if error}
    <p role="alert" class="text-2xs text-destructive">{error}</p>
  {/if}

  <div class="flex items-center justify-end gap-2">
    {#if saved}
      <span class="text-2xs text-success"><Text text={copy("agents.providers.config_saved")} /></span>
    {/if}
    <Button type="submit" size="sm" variant="outline" tabindex={-1} disabled={saving}>
      <Text text={copy("agents.providers.config_save")} />
    </Button>
  </div>
</form>
