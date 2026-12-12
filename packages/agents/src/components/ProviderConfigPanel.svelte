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
  import {
    readAntigravityConfig,
    readBinaryPath,
    runProviderAction,
    type ProviderActionState,
  } from "../lib/providerSetup";
  import { updateProviderConfig } from "../lib/t3Providers";
  import FormInput from "./FormInput.svelte";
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
  const action = $state<ProviderActionState>({ busy: false, error: null });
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
    saved = false;
    const ok = await runProviderAction(action, () => updateProviderConfig(environmentId, provider, buildConfigPatch()));
    if (!ok) return;
    apiKey = "";
    saved = true;
    setTimeout(() => (saved = false), 1500);
  }
</script>

<form class="flex flex-col gap-2.5 bg-muted/20 px-3.5 py-2.5" onsubmit={(event) => void save(event)}>
  {#if isAntigravity}
    <div class="flex items-center justify-between gap-2">
      <span class="text-2xs text-muted-foreground"><Text text={copy("agents.providers.config_auth_method")} /></span>
      <Button type="button" size="sm" variant="outline" tabindex={-1} disabled={action.busy} onclick={pickAuthMethod}>
        {methodLabel}
      </Button>
    </div>

    {#if needsApiKey}
      <FormInput
        label={copy("agents.providers.config_api_key")}
        type="password"
        disabled={action.busy}
        placeholder={plain(copy("agents.providers.config_optional"))}
        value={apiKey}
        onInput={(next: string) => {
          apiKey = next;
        }}
      />
    {/if}

    {#if needsGcp}
      <div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <FormInput
          label={copy("agents.providers.config_gcp_project")}
          disabled={action.busy}
          placeholder={plain(copy("agents.providers.config_gcp_project_placeholder"))}
          value={gcpProject}
          onInput={(next: string) => {
            gcpProject = next;
          }}
        />
        <FormInput
          label={copy("agents.providers.config_gcp_location")}
          disabled={action.busy}
          placeholder={plain(copy("agents.providers.config_gcp_location_placeholder"))}
          value={gcpLocation}
          onInput={(next: string) => {
            gcpLocation = next;
          }}
        />
      </div>
    {/if}
  {/if}

  <FormInput
    label={copy("agents.providers.config_binary_path")}
    disabled={action.busy}
    placeholder={plain(copy("agents.providers.config_binary_placeholder"))}
    value={binaryPath}
    onInput={(next: string) => {
      binaryPath = next;
    }}
  />

  {#if action.error}
    <p role="alert" class="text-2xs text-destructive">{action.error}</p>
  {/if}

  <div class="flex items-center justify-end gap-2">
    {#if saved}
      <span class="text-2xs text-success"><Text text={copy("agents.providers.config_saved")} /></span>
    {/if}
    <Button type="submit" size="sm" variant="outline" tabindex={-1} disabled={action.busy}>
      <Text text={copy("agents.providers.config_save")} />
    </Button>
  </div>
</form>
