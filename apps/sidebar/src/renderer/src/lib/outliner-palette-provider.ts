// SurfacePaletteProvider bridging contextual Outliner actions into Context's unified Cmd+T Command Bar.
import type { SurfacePaletteCommand, SurfacePaletteProvider } from "@context/agents";
import { getOutlinerActions } from "./outliner-actions";

export interface OutlinerPaletteProviderDeps {
  readonly isActive: () => boolean;
}

export function createOutlinerPaletteProvider(deps: OutlinerPaletteProviderDeps): SurfacePaletteProvider {
  return {
    id: "outliner",
    label: "Outliner",
    isActive: deps.isActive,
    getCommands: (): SurfacePaletteCommand[] =>
      getOutlinerActions().map((action) => ({
        kind: "command",
        key: `outliner:cmd:${action.id}`,
        title: action.title,
        surface: "Outliner",
        category: action.category,
        shortcut: action.shortcut,
        keywords: `${action.keywords} outliner`,
        enabled: true,
        run: () => void action.run(),
      })),
  };
}
