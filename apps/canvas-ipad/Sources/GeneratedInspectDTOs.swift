// AUTO-GENERATED from crates/canvas-client/dtos.json by scripts/gen-canvas-bindings.ts.
// Do not edit manually; run `node scripts/gen-canvas-bindings.ts`.

import Foundation

struct CanvasInspectViewport: Codable, Equatable, Sendable {
  let width: Double
  let height: Double
  let dpr: Double
}

struct CanvasInspectCamera: Codable, Equatable, Sendable {
  let x: Double
  let y: Double
  let zoom: Double
}

struct CanvasInspectCardRun: Codable, Equatable, Sendable {
  let left: Double
  let top: Double
  let right: Double
  let bottom: Double
  let kind: String
  let text: String
}

struct CanvasInspectCard: Codable, Equatable, Identifiable, Sendable {
  let id: String
  let left: Double
  let top: Double
  let right: Double
  let bottom: Double
  let width: Double
  let height: Double
  let rotationRad: Double
  let chrome: String
  let font: String
  let isEditing: Bool
  let isLocked: Bool
  let runs: [CanvasInspectCardRun]
}

struct CanvasInspectSection: Codable, Equatable, Identifiable, Sendable {
  let id: String
  let left: Double
  let top: Double
  let width: Double
  let height: Double
  let title: String
  let pillLeft: Double
  let pillTop: Double
  let pillWidth: Double
  let pillHeight: Double
  let isEditing: Bool
}

struct CanvasInspectConnector: Codable, Equatable, Identifiable, Sendable {
  let id: String
  let startX: Double
  let startY: Double
  let endX: Double
  let endY: Double
  let label: String
  let labelLeft: Double?
  let labelTop: Double?
  let labelWidth: Double?
  let labelHeight: Double?
  let isEditing: Bool
}

struct CanvasInspectSelectionBox: Codable, Equatable, Sendable {
  let left: Double
  let top: Double
  let width: Double
  let height: Double
  let rotationRad: Double
}

struct CanvasInspectRect: Codable, Equatable, Sendable {
  let left: Double
  let top: Double
  let width: Double
  let height: Double
}

struct CanvasInspectPoint: Codable, Equatable, Sendable {
  let x: Double
  let y: Double
}

struct CanvasInspectHandle: Codable, Equatable, Sendable {
  let kind: String
  let x: Double
  let y: Double
}

struct CanvasInspectSnapGuide: Codable, Equatable, Sendable {
  let axis: String
  let pos: Double
}

struct CanvasInspectConnectorHandle: Codable, Equatable, Sendable {
  let kind: String
  let x: Double
  let y: Double
  let bound: Bool?
}

struct CanvasInspectSelection: Codable, Equatable, Sendable {
  let selectedCount: Int?
  let selectedIds: [String]?
  let box: CanvasInspectSelectionBox?
  let handles: [CanvasInspectHandle]
  let rotateHandle: CanvasInspectPoint?
  let hoverBox: CanvasInspectRect?
  let marquee: CanvasInspectRect?
  let lassoPoints: [CanvasInspectPoint]
  let snapGuides: [CanvasInspectSnapGuide]
  let connectorHandles: [CanvasInspectConnectorHandle]
  let connectorSnapPoint: CanvasInspectPoint?
}

struct CanvasInspectMedia: Codable, Equatable, Identifiable, Sendable {
  let id: String
  let left: Double
  let top: Double
  let width: Double
  let height: Double
  let kind: String
  let sha256: String
  let pageIndex: UInt32?
  let isLocked: Bool
  let status: String
}

struct CanvasInspectWidget: Codable, Equatable, Identifiable, Sendable {
  let id: String
  let left: Double
  let top: Double
  let width: Double
  let height: Double
  let active: Bool
  let hasSnapshot: Bool
  let status: String
}

struct CanvasInspectPeer: Codable, Equatable, Identifiable, Sendable {
  let peerId: String
  let name: String
  let x: Double
  let y: Double
  var id: String { peerId }
}

struct CanvasViewportInspection: Codable, Equatable, Sendable {
  let viewport: CanvasInspectViewport
  let camera: CanvasInspectCamera
  let fontGeneration: UInt64
  let cards: [CanvasInspectCard]
  let sections: [CanvasInspectSection]
  let connectors: [CanvasInspectConnector]
  let selection: CanvasInspectSelection
  let media: [CanvasInspectMedia]
  let widgets: [CanvasInspectWidget]
  let peers: [CanvasInspectPeer]
}
