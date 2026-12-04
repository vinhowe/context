import Foundation

/// Pure-Swift copy of a `CanvasFrameView` slice for unit testing `DrawOp` and Slug buffers
/// via `@testable import CanvasIPad` without re-importing `CanvasBridgingHeader.h`.
struct CanvasFrameSnapshot: Sendable {
  let originX: Double
  let originY: Double
  let zoom: Double
  let drawOps: [Float]
  let rects: [Float]
  let ink: [Float]
  let glyphs: [Float]
  let slugCurves: [Float]
  let slugBands: [UInt32]
  let slugEpoch: UInt64
  let imageQuads: [Float]
  let imageAssetsEpoch: UInt64
  let nodeCount: Int
  let canUndo: Bool
  let canRedo: Bool
}
