export interface InspectBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

function asRecord(v: unknown, label: string): Record<string, unknown> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) {
    throw new Error(`Expected object for ${label}, got ${typeof v}`);
  }
  return v as Record<string, unknown>;
}

function asString(v: unknown, label: string): string {
  if (typeof v !== "string") throw new Error(`Expected string for ${label}, got ${typeof v}`);
  return v;
}

function asNumber(v: unknown, label: string): number {
  if (typeof v !== "number" || !Number.isFinite(v)) {
    throw new Error(`Expected finite number for ${label}, got ${String(v)}`);
  }
  return v;
}

function asBoolean(v: unknown, label: string): boolean {
  if (typeof v !== "boolean") throw new Error(`Expected boolean for ${label}, got ${typeof v}`);
  return v;
}

function asArray(v: unknown, label: string): unknown[] {
  if (!Array.isArray(v)) throw new Error(`Expected array for ${label}, got ${typeof v}`);
  return v;
}

interface InspectPoint {
  x: number;
  y: number;
}

interface InspectRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface InspectCardRun {
  left: number;
  top: number;
  right: number;
  bottom: number;
  kind: string;
  text: string;
}

export interface InspectCard extends InspectBox {
  id: string;
  rotationRad: number;
  chrome: string;
  font: string;
  isEditing: boolean;
  isLocked: boolean;
  runs: InspectCardRun[];
}

export interface InspectSection extends InspectRect {
  id: string;
  title: string;
  pillLeft: number;
  pillTop: number;
  pillWidth: number;
  pillHeight: number;
  isEditing: boolean;
}

export interface InspectConnector {
  id: string;
  startX: number;
  startY: number;
  endX: number;
  endY: number;
  label: string;
  labelLeft?: number;
  labelTop?: number;
  labelWidth?: number;
  labelHeight?: number;
  isEditing: boolean;
}

interface InspectSelectionBox extends InspectRect {
  rotationRad: number;
}

interface InspectSelectionHandle extends InspectPoint {
  kind: string;
}

export interface InspectConnectorHandle extends InspectPoint {
  kind: string;
  bound?: boolean;
}

interface InspectSnapGuide {
  axis: string;
  pos: number;
}

export interface InspectSelection {
  box?: InspectSelectionBox;
  handles: InspectSelectionHandle[];
  rotateHandle?: InspectPoint;
  hoverBox?: InspectRect;
  marquee?: InspectRect;
  lassoPoints: InspectPoint[];
  snapGuides: InspectSnapGuide[];
  connectorHandles: InspectConnectorHandle[];
  connectorSnapPoint?: InspectPoint;
  selectedCount?: number;
  selectedIds?: string[];
}

interface InspectMedia extends InspectRect {
  id: string;
  kind: string;
  sha256: string;
  pageIndex?: number;
  isLocked: boolean;
  status: string;
}

interface InspectWidget extends InspectRect {
  id: string;
  active: boolean;
  hasSnapshot: boolean;
  status: string;
}

interface InspectPeer extends InspectPoint {
  peerId: string;
  name: string;
}

export interface CanvasViewportInspection {
  viewport: { width: number; height: number; dpr: number };
  camera: { x: number; y: number; zoom: number };
  fontGeneration: number;
  cards: InspectCard[];
  sections: InspectSection[];
  connectors: InspectConnector[];
  selection: InspectSelection;
  media: InspectMedia[];
  widgets: InspectWidget[];
  peers: InspectPeer[];
}

const isMissing = (v: unknown): boolean => v === undefined || v === null;
const optNum = (v: unknown, label: string): number | undefined => (isMissing(v) ? undefined : asNumber(v, label));
const optBool = (v: unknown, label: string): boolean | undefined => (isMissing(v) ? undefined : asBoolean(v, label));

function parsePoint(v: unknown, label: string): InspectPoint {
  const r = asRecord(v, label);
  return { x: asNumber(r.x, `${label}.x`), y: asNumber(r.y, `${label}.y`) };
}

function parseRect(v: unknown, label: string): InspectRect {
  const r = asRecord(v, label);
  return {
    left: asNumber(r.left, `${label}.left`),
    top: asNumber(r.top, `${label}.top`),
    width: asNumber(r.width, `${label}.width`),
    height: asNumber(r.height, `${label}.height`),
  };
}

const optPoint = (v: unknown, label: string): InspectPoint | undefined =>
  isMissing(v) ? undefined : parsePoint(v, label);
const optRect = (v: unknown, label: string): InspectRect | undefined =>
  isMissing(v) ? undefined : parseRect(v, label);

function parseRun(v: unknown): InspectCardRun {
  const r = asRecord(v, "card.run");
  return {
    left: asNumber(r.left, "run.left"),
    top: asNumber(r.top, "run.top"),
    right: asNumber(r.right, "run.right"),
    bottom: asNumber(r.bottom, "run.bottom"),
    kind: asString(r.kind, "run.kind"),
    text: asString(r.text, "run.text"),
  };
}

function parseCard(v: unknown): InspectCard {
  const r = asRecord(v, "card");
  return {
    id: asString(r.id, "card.id"),
    left: asNumber(r.left, "card.left"),
    top: asNumber(r.top, "card.top"),
    right: asNumber(r.right, "card.right"),
    bottom: asNumber(r.bottom, "card.bottom"),
    width: asNumber(r.width, "card.width"),
    height: asNumber(r.height, "card.height"),
    rotationRad: asNumber(r.rotationRad, "card.rotationRad"),
    chrome: asString(r.chrome, "card.chrome"),
    font: asString(r.font, "card.font"),
    isEditing: asBoolean(r.isEditing, "card.isEditing"),
    isLocked: asBoolean(r.isLocked, "card.isLocked"),
    runs: asArray(r.runs, "card.runs").map(parseRun),
  };
}

function parseSection(v: unknown): InspectSection {
  const r = asRecord(v, "section");
  return {
    id: asString(r.id, "section.id"),
    ...parseRect(r, "section"),
    title: asString(r.title, "section.title"),
    pillLeft: asNumber(r.pillLeft, "section.pillLeft"),
    pillTop: asNumber(r.pillTop, "section.pillTop"),
    pillWidth: asNumber(r.pillWidth, "section.pillWidth"),
    pillHeight: asNumber(r.pillHeight, "section.pillHeight"),
    isEditing: asBoolean(r.isEditing, "section.isEditing"),
  };
}

function parseConnector(v: unknown): InspectConnector {
  const r = asRecord(v, "connector");
  const labelLeft = optNum(r.labelLeft, "connector.labelLeft");
  const labelTop = optNum(r.labelTop, "connector.labelTop");
  const labelWidth = optNum(r.labelWidth, "connector.labelWidth");
  const labelHeight = optNum(r.labelHeight, "connector.labelHeight");
  return {
    id: asString(r.id, "connector.id"),
    startX: asNumber(r.startX, "connector.startX"),
    startY: asNumber(r.startY, "connector.startY"),
    endX: asNumber(r.endX, "connector.endX"),
    endY: asNumber(r.endY, "connector.endY"),
    label: asString(r.label, "connector.label"),
    ...(labelLeft !== undefined ? { labelLeft } : {}),
    ...(labelTop !== undefined ? { labelTop } : {}),
    ...(labelWidth !== undefined ? { labelWidth } : {}),
    ...(labelHeight !== undefined ? { labelHeight } : {}),
    isEditing: asBoolean(r.isEditing, "connector.isEditing"),
  };
}

function parseSelBox(v: unknown): InspectSelectionBox | undefined {
  if (isMissing(v)) return undefined;
  const r = asRecord(v, "selection.box");
  return { ...parseRect(r, "selection.box"), rotationRad: asNumber(r.rotationRad, "selection.box.rotationRad") };
}

function parseSelHandle(v: unknown): InspectSelectionHandle {
  const r = asRecord(v, "selection.handle");
  return { kind: asString(r.kind, "handle.kind"), ...parsePoint(r, "handle") };
}

function parseConnHandle(v: unknown): InspectConnectorHandle {
  const r = asRecord(v, "selection.connectorHandle");
  const bound = optBool(r.bound, "connectorHandle.bound");
  return {
    kind: asString(r.kind, "connectorHandle.kind"),
    ...parsePoint(r, "connectorHandle"),
    ...(bound !== undefined ? { bound } : {}),
  };
}

function parseGuide(v: unknown): InspectSnapGuide {
  const r = asRecord(v, "snapGuide");
  return { axis: asString(r.axis, "snapGuide.axis"), pos: asNumber(r.pos, "snapGuide.pos") };
}

function parseSelectedIds(v: unknown): string[] | undefined {
  if (isMissing(v)) return undefined;
  return asArray(v, "selection.selectedIds").map((x) => asString(x, "selection.selectedId"));
}

function definedEntries<T extends Record<string, unknown>>(obj: T): Partial<T> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) out[k] = v;
  }
  return out as Partial<T>;
}

function parseSelection(v: unknown): InspectSelection {
  const r = asRecord(v, "selection");
  const optional = definedEntries({
    box: parseSelBox(r.box),
    rotateHandle: optPoint(r.rotateHandle, "selection.rotateHandle"),
    hoverBox: optRect(r.hoverBox, "selection.hoverBox"),
    marquee: optRect(r.marquee, "selection.marquee"),
    connectorSnapPoint: optPoint(r.connectorSnapPoint, "selection.connectorSnapPoint"),
    selectedCount: optNum(r.selectedCount, "selection.selectedCount"),
    selectedIds: parseSelectedIds(r.selectedIds),
  });
  return {
    ...optional,
    handles: asArray(r.handles ?? [], "selection.handles").map(parseSelHandle),
    lassoPoints: asArray(r.lassoPoints ?? [], "selection.lassoPoints").map((p) => parsePoint(p, "lassoPoint")),
    snapGuides: asArray(r.snapGuides ?? [], "selection.snapGuides").map(parseGuide),
    connectorHandles: asArray(r.connectorHandles ?? [], "selection.connectorHandles").map(parseConnHandle),
  };
}

function parseMedia(v: unknown): InspectMedia {
  const r = asRecord(v, "media");
  const pageIndex = optNum(r.pageIndex, "media.pageIndex");
  return {
    id: asString(r.id, "media.id"),
    ...parseRect(r, "media"),
    kind: asString(r.kind, "media.kind"),
    sha256: asString(r.sha256, "media.sha256"),
    ...(pageIndex !== undefined ? { pageIndex } : {}),
    isLocked: asBoolean(r.isLocked, "media.isLocked"),
    status: asString(r.status, "media.status"),
  };
}

function parseWidget(v: unknown): InspectWidget {
  const r = asRecord(v, "widget");
  return {
    id: asString(r.id, "widget.id"),
    ...parseRect(r, "widget"),
    active: asBoolean(r.active, "widget.active"),
    hasSnapshot: asBoolean(r.hasSnapshot, "widget.hasSnapshot"),
    status: asString(r.status, "widget.status"),
  };
}

function parsePeer(v: unknown): InspectPeer {
  const r = asRecord(v, "peer");
  return { peerId: asString(r.peerId, "peer.peerId"), name: asString(r.name, "peer.name"), ...parsePoint(r, "peer") };
}

export function parseViewportInspection(raw: unknown): CanvasViewportInspection {
  const r = asRecord(raw, "CanvasViewportInspection");
  const vp = asRecord(r.viewport, "viewport");
  const cam = asRecord(r.camera, "camera");
  return {
    viewport: {
      width: asNumber(vp.width, "vp.w"),
      height: asNumber(vp.height, "vp.h"),
      dpr: asNumber(vp.dpr, "vp.dpr"),
    },
    camera: { x: asNumber(cam.x, "cam.x"), y: asNumber(cam.y, "cam.y"), zoom: asNumber(cam.zoom, "cam.zoom") },
    fontGeneration: asNumber(r.fontGeneration, "fontGeneration"),
    cards: asArray(r.cards, "cards").map(parseCard),
    sections: asArray(r.sections, "sections").map(parseSection),
    connectors: asArray(r.connectors, "connectors").map(parseConnector),
    selection: parseSelection(r.selection),
    media: asArray(r.media, "media").map(parseMedia),
    widgets: asArray(r.widgets, "widgets").map(parseWidget),
    peers: asArray(r.peers, "peers").map(parsePeer),
  };
}
