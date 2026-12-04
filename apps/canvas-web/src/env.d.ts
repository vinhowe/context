/// <reference types="@sveltejs/kit" />

declare const __BUILD_COMMIT__: string;
declare const __BUILD_BRANCH__: string;
declare const __BUILD_DIRTY__: boolean;

declare module "virtual:copy-catalog" {
  export const initialCatalog: Record<
    string,
    {
      status: "draft" | "approved";
      template?: string;
      variants?: Record<string, string>;
    }
  >;
}

declare module "$canvas-wasm" {
  export interface InitOutput {
    readonly memory: WebAssembly.Memory;
  }

  export function styleSchemaJson(): string;

  export class WasmCanvas {
    constructor(boardId: string);
    free(): void;
    setToolMode(mode: string): void;
    toolMode(): string;
    setPrimaryInputCoarse(coarse: boolean): void;
    setThemeDark(isDark: boolean): void;
    registerFont(key: string, bytes: Uint8Array | number[]): boolean;
    needsRedraw(): boolean;
    takeNeedsRedraw(): boolean;
    fontGeneration(): bigint;
    neededFallbackScripts(): number;
    glyphDataPtr(): number;
    glyphFloatCount(): number;
    slugCurveDataPtr(): number;
    slugCurveFloatCount(): number;
    slugBandDataPtr(): number;
    slugBandU32Count(): number;
    slugEpoch(): bigint;
    imageQuadDataPtr(): number;
    imageQuadFloatCount(): number;
    imageAssetsEpoch(): bigint;
    imageAssetsJson(): string;
    imageAssetDataUrl(textureId: number): string | undefined;
    setDpr(dpr: number): void;
    setHtmlInCanvasEnabled(enabled: boolean): void;
    setMediaAssetStatus(sha256: string, pageIndex: number | null | undefined, status: string): void;
    inspectViewportJson(): string;
    toggleEraser(): string;
    togglePreviousTool(): string;
    selectPenPreset(index: number): void;
    setPenPresetWidth(index: number, width: number): void;
    selectEraserPreset(index: number): void;
    setEraserPresetRadius(index: number, radius: number): void;
    setEraserMode(mode: string): void;
    selectColor(index: number): void;
    addColorOklch(l: number, c: number, h: number): number;
    setVimMode(enabled: boolean): void;
    applyToolPrefsJson(prefsJson: string): boolean;
    toolPrefsJson(): string;
    activePenWidth(): number;
    activeEraserRadius(): number;
    pan(dx: number, dy: number): void;
    zoom(anchorX: number, anchorY: number, factor: number): void;
    resetCamera(): void;
    pointerDown(x: number, y: number, tsMs: number, pressure: number): void;
    pointerMoveBatch(packed: Float64Array): void;
    pointerUp(x: number, y: number, tsMs: number, pressure: number): void;
    pointerCancel(): void;
    createCardCentered(viewportW: number, viewportH: number, label: string): string;
    undo(): boolean;
    redo(): boolean;
    canUndo(): boolean;
    canRedo(): boolean;
    nodeCount(): number;
    prepareFrame(viewportW: number, viewportH: number): void;
    rectDataPtr(): number;
    rectFloatCount(): number;
    inkDataPtr(): number;
    inkFloatCount(): number;
    drawOpDataPtr(): number;
    drawOpFloatCount(): number;
    overlayDrawOpStart?(): number;
    cameraOriginX(): number;
    cameraOriginY(): number;
    cameraZoom(): number;
    dispatchJson(commandJson: string): void;
    exportFlightTraceJson(): string;
    semanticTreeJson(): string;
    semanticHash(): bigint;
    searchActionsJson(query: string, isApple: boolean): string;
    runAction(actionId: string, viewportW: number, viewportH: number): string;
    runActionWithSourceJson(actionId: string, source: string, viewportW: number, viewportH: number): string;
    handleKeyDown(key: string, code: string, mods: number, nowMs: number): string;
    handleKeyUp(code: string, nowMs: number): string;
    setReadOnly(readOnly: boolean): void;
    isReadOnly(): boolean;
    hitTestSelectionHandle(screenX: number, screenY: number): string | undefined;
    resolveDoubleClickAtJson(screenX: number, screenY: number): string;
    setKeybindOverride(actionId: string, chord: string): void;
    setClientIdentity(clientId: string, displayName: string, clientKind: string): void;
    syncConnected(): void;
    syncDisconnected(): void;
    drainSyncOutboxJson(): string;
    receiveSyncMsgJson(msgJson: string): boolean;
    receiveSnapshotBin?(bytes: Uint8Array): boolean;
    exportSnapshotBin?(): Uint8Array;
    lastSeenSeq?(): bigint;
    queuePresence(screenX: number, screenY: number, visible: boolean): void;
    stepPresence(dtSecs: number): number;
    remotePeersScreenJson(): string;
    syncPendingCount(): number;
    undoAgentTurn(turnId: string): boolean;
    beginEditingAt(screenX: number, screenY: number): string;
    beginEditingNode(nodeId: string): string;
    endEditing(): void;
    activeEditSessionJson(): string;
    applyTextSplice(
      nodeId: string,
      utf16Start: number,
      utf16DeleteLen: number,
      insertText: string,
      nextCaret: number,
    ): boolean;
    visibleSectionsJson(viewportW: number, viewportH: number): string;
    visibleConnectorsJson(viewportW: number, viewportH: number): string;
    layoutMathJson(latex: string, displayMode: boolean): string;
    selectionOverlayJson(): string;
    setSelectionFont(font: string): void;
    setSelectionAlign(align: string): void;
    setSelectedTextSizing(sizing: string): void;
    setSelectedTextSize(sizePx: number): void;
    adjustSelectionFontSize(deltaPx: number): void;
    setSelectionInkColor(l: number, c: number, h: number): void;
    adjustSelectionInkWidth(delta: number): void;
    setSectionTitle(nodeId: string, title: string): void;
    setEditingSection(nodeId?: string | null): void;
    setSelectionSectionFill(l: number, c: number, h: number): void;
    setSelectionConnectorColor(l: number, c: number, h: number): void;
    adjustSelectionConnectorWidth(delta: number): void;
    setSelectionConnectorCaps(startCap: string, endCap: string): void;
    cycleSelectionConnectorCaps(): void;
    setConnectorLabel(nodeId: string, label: string): boolean;
    setEditingConnector(nodeId?: string | null): void;
    hitTestConnectorAt(screenX: number, screenY: number): string | undefined;
    prepareContextMenuAtJson(screenX: number, screenY: number, isApple: boolean): string;
    pointerDownUnified(x: number, y: number, tsMs: number, pressure: number, mods: number, forcePan: boolean): void;
    pointerMoveUnifiedBatch(packed: Float64Array, mods: number): void;
    pointerUpUnified(x: number, y: number, tsMs: number, pressure: number): void;
    pointerHoverUnified(screenX: number, screenY: number, mods: number): void;
    clearHover(): void;
    visibleWidgetsJson(viewportW: number, viewportH: number): string;
    widgetHtml(nodeId: string): string | undefined;
    activeWidgetSessionJson(): string;
    beginWidgetInteraction(nodeId: string): string;
    beginWidgetInteractionAt(worldX: number, worldY: number): string;
    endWidgetInteraction(): void;
    setWidgetPaused(nodeId: string, paused: boolean): boolean;
    toggleWidgetPaused(nodeId: string): boolean;
    setWidgetTitle(nodeId: string, title: string): boolean;
    setEditingWidget(nodeId?: string | null): void;
    createWidgetJson(specJson: string): string;
    resizeNode(nodeId: string, width: number, height: number): boolean;
    updateWidgetState(nodeId: string, stateJson: string, summary?: string | null): boolean;
    updateWidgetRuntime(nodeId: string, snapshotDataUrl?: string | null, errorMessage?: string | null): boolean;
    pendingOcrStrokesJson(): string;
    applyInkOcr(
      nodeId: string,
      ocrText: string,
      confidence: number,
      lang: string | null | undefined,
      updatedAtMs: number,
    ): boolean;
  }

  export default function init(): Promise<InitOutput>;
}
