export { default as AgentsView } from "./AgentsView.svelte";
export { default as PaletteDialog } from "./components/PaletteDialog.svelte";
export { default as AgentThreadPane } from "./components/Thread.svelte";
export { layout as agentsLayout } from "./lib/layout.svelte";
export { environmentId as agentsEnvironmentId, machines as agentsMachines } from "./lib/machines";
export { mruStore } from "./lib/mru.svelte";
export { route as agentsRoute } from "./lib/route.svelte";
export { agentThreadSummaries, type AgentThreadSummary } from "./lib/threadSummaries";
export type {
  ExternalQuickItem,
  PaletteCheckState,
  PaletteDestination,
  PaletteDestinationHost,
  SurfacePaletteCommand,
  SurfacePaletteItem,
  SurfacePaletteProvider,
} from "./lib/palette-provider";
export type { AgentDraftSeed, AgentIssuesTarget, AgentSurfaceIntent, AgentThreadRef } from "./lib/types";
