import simd

/// Matches `struct AtlasTile` in `GeneratedInkAtlasShader.metal` (32 bytes, 8-byte aligned).
struct AtlasTileUniform {
  var minPt: SIMD2<Float>
  var invSpanPt: SIMD2<Float>
  var atlasOrigin: SIMD2<Float>
  var atlasScale: SIMD2<Float>
}

struct MetalAtlasViewport: Sendable {
  let widthPt: Float
  let heightPt: Float
  let dpr: Float
  let zoom: Float
  let anchorOffsetRel: SIMD2<Float>

  init(
    widthPt: Float,
    heightPt: Float,
    dpr: Float,
    zoom: Float = 1.0,
    anchorOffsetRel: SIMD2<Float> = .zero
  ) {
    self.widthPt = widthPt
    self.heightPt = heightPt
    self.dpr = dpr
    self.zoom = zoom
    self.anchorOffsetRel = anchorOffsetRel
  }
}

struct MetalStrokeBounds: Equatable, Sendable {
  let minPt: SIMD2<Float>
  let maxPt: SIMD2<Float>
}

struct TranslucentInkOp: Equatable, Sendable {
  let compIdx: Int
  let startSeg: Int
  let segCount: Int
  let opacity: Float
  let bounds: MetalStrokeBounds
}

struct PackedMetalAtlasTile: Equatable, Sendable {
  let tileIdx: Int
  let compIdx: Int
  let startSeg: Int
  let segCount: Int
  let opacity: Float
  let minPt: SIMD2<Float>
  let maxPt: SIMD2<Float>
  let atlasX: Int
  let atlasY: Int
  let tileW: Int
  let tileH: Int
}

struct MetalAtlasPackResult: Equatable, Sendable {
  let atlasDim: Int
  let tiles: [PackedMetalAtlasTile]
  let compToTile: [Int]
  let hasOverflow: Bool

  static let empty = MetalAtlasPackResult(atlasDim: 0, tiles: [], compToTile: [], hasOverflow: false)
}

struct MetalCompositeRun: Equatable, Sendable {
  let firstTile: Int
  let tileCount: Int
  let nextOpIdx: Int
  let nextCompIdx: Int
}

/// Pure shelf-packer and run-coalescer for Metal's pre-pass translucent stroke atlas.
/// Mirrors `apps/canvas-web/src/lib/gpu/ink-atlas-pack.ts` with anchor-relative world bounds projection.
enum MetalStrokeAtlasPack {
  static let drawOpFloats = 8
  static let drawOpInkKind = 1
  static let tileGutterPx = 1
  static let initialAtlasDim = 2048
  static let maxAtlasDim = 4096
  static let tileOverflow = -1
  static let tileOffscreen = -2
  static let opaqueThreshold: Float = 0.999

  /// Project anchor-relative world bounds from `draw_ops[4..8]` into clamped logical viewport points.
  static func projectDrawOpBounds(
    rawMin: SIMD2<Float>,
    rawMax: SIMD2<Float>,
    viewport: MetalAtlasViewport
  ) -> MetalStrokeBounds? {
    let z = max(viewport.zoom, 1e-4)
    let pMin = (rawMin + viewport.anchorOffsetRel) * z
    let pMax = (rawMax + viewport.anchorOffsetRel) * z
    guard pMin.x.isFinite, pMin.y.isFinite, pMax.x.isFinite, pMax.y.isFinite else { return nil }
    let vpW = max(1.0, viewport.widthPt)
    let vpH = max(1.0, viewport.heightPt)
    let minX = min(max(floor(pMin.x), 0.0), vpW)
    let minY = min(max(floor(pMin.y), 0.0), vpH)
    let maxX = min(max(ceil(pMax.x), minX), vpW)
    let maxY = min(max(ceil(pMax.y), minY), vpH)
    guard maxX > minX, maxY > minY else { return nil }
    return MetalStrokeBounds(minPt: SIMD2<Float>(minX, minY), maxPt: SIMD2<Float>(maxX, maxY))
  }

  /// Collect all translucent `drawOpInk` ops from a flat `draw_ops` buffer with sequential `compIdx`.
  static func collectTranslucentInkOps(
    opPtr: UnsafePointer<Float>,
    opCount: Int
  ) -> [TranslucentInkOp] {
    var out: [TranslucentInkOp] = []
    var compIdx = 0
    for opIdx in 0..<opCount {
      let base = opIdx * drawOpFloats
      let kind = Int(opPtr[base].rounded())
      let count = Int(opPtr[base + 2].rounded())
      let opacity = opPtr[base + 3]
      guard kind == drawOpInkKind, count > 0, opacity < opaqueThreshold else { continue }
      let bounds = MetalStrokeBounds(
        minPt: SIMD2<Float>(opPtr[base + 4], opPtr[base + 5]),
        maxPt: SIMD2<Float>(opPtr[base + 6], opPtr[base + 7])
      )
      out.append(
        TranslucentInkOp(
          compIdx: compIdx,
          startSeg: Int(opPtr[base + 1].rounded()),
          segCount: count,
          opacity: opacity,
          bounds: bounds
        )
      )
      compIdx += 1
    }
    return out
  }

  /// Convenience overload for Swift unit tests and array callers.
  static func collectTranslucentInkOps(opFloats: [Float]) -> [TranslucentInkOp] {
    let opCount = opFloats.count / drawOpFloats
    guard opCount > 0 else { return [] }
    return opFloats.withUnsafeBufferPointer { buf in
      guard let base = buf.baseAddress else { return [] }
      return collectTranslucentInkOps(opPtr: base, opCount: opCount)
    }
  }

  /// Shelf-pack translucent ink ops into a 2048px atlas, growing to `maxDim` (default 4096) on overflow.
  static func pack(
    _ ops: [TranslucentInkOp],
    viewport: MetalAtlasViewport,
    maxDim: Int = maxAtlasDim
  ) -> MetalAtlasPackResult {
    guard !ops.isEmpty, maxDim > tileGutterPx * 2 else { return .empty }
    let initialDim = min(initialAtlasDim, maxDim)
    let first = tryShelfPack(ops, viewport: viewport, atlasDim: initialDim)
    if !first.hasOverflow || maxDim <= initialDim { return first }
    return tryShelfPack(ops, viewport: viewport, atlasDim: maxDim)
  }

  /// Coalesce consecutive atlas-packed translucent ink ops starting at `startOpIdx` into one instanced draw.
  /// Offscreen (`tileOffscreen`) and empty (`count <= 0`) ops are skipped without breaking z-order.
  static func coalesceCompositeRun(
    opPtr: UnsafePointer<Float>,
    opCount: Int,
    startOpIdx: Int,
    startCompIdx: Int,
    compToTile: [Int]
  ) -> MetalCompositeRun? {
    let firstTile = tileIndex(for: startCompIdx, in: compToTile)
    guard firstTile >= 0 else { return nil }
    var runLen = 1
    var opIdx = startOpIdx + 1
    var compIdx = startCompIdx + 1
    while opIdx < opCount {
      let base = opIdx * drawOpFloats
      let kind = Int(opPtr[base].rounded())
      let count = Int(opPtr[base + 2].rounded())
      if count <= 0 {
        opIdx += 1
        continue
      }
      let opacity = opPtr[base + 3]
      guard kind == drawOpInkKind, opacity < opaqueThreshold else { break }
      let nextTile = tileIndex(for: compIdx, in: compToTile)
      if nextTile == tileOffscreen {
        opIdx += 1
        compIdx += 1
        continue
      }
      guard nextTile == firstTile + runLen else { break }
      runLen += 1
      opIdx += 1
      compIdx += 1
    }
    return MetalCompositeRun(
      firstTile: firstTile,
      tileCount: runLen,
      nextOpIdx: opIdx,
      nextCompIdx: compIdx
    )
  }

  static func tileIndex(for compIdx: Int, in compToTile: [Int]) -> Int {
    guard compIdx >= 0, compIdx < compToTile.count else { return tileOverflow }
    return compToTile[compIdx]
  }

  private static func tryShelfPack(
    _ ops: [TranslucentInkOp],
    viewport: MetalAtlasViewport,
    atlasDim: Int
  ) -> MetalAtlasPackResult {
    let dpr = max(1.0, viewport.dpr)
    var tiles: [PackedMetalAtlasTile] = []
    tiles.reserveCapacity(ops.count)
    var compToTile = [Int](repeating: tileOverflow, count: ops.count)
    var cursorX = tileGutterPx
    var cursorY = tileGutterPx
    var shelfH = 0
    var hasOverflow = false

    for op in ops {
      guard let clamped = projectDrawOpBounds(rawMin: op.bounds.minPt, rawMax: op.bounds.maxPt, viewport: viewport) else {
        compToTile[op.compIdx] = tileOffscreen
        continue
      }
      let tileW = max(1, Int(ceil((clamped.maxPt.x - clamped.minPt.x) * dpr)))
      let tileH = max(1, Int(ceil((clamped.maxPt.y - clamped.minPt.y) * dpr)))
      if tileW + tileGutterPx * 2 > atlasDim || tileH + tileGutterPx * 2 > atlasDim {
        hasOverflow = true
        continue
      }
      if cursorX + tileW + tileGutterPx > atlasDim {
        cursorX = tileGutterPx
        cursorY += shelfH + tileGutterPx
        shelfH = 0
      }
      if cursorY + tileH + tileGutterPx > atlasDim {
        hasOverflow = true
        continue
      }
      let tileIdx = tiles.count
      tiles.append(
        PackedMetalAtlasTile(
          tileIdx: tileIdx,
          compIdx: op.compIdx,
          startSeg: op.startSeg,
          segCount: op.segCount,
          opacity: op.opacity,
          minPt: clamped.minPt,
          maxPt: clamped.maxPt,
          atlasX: cursorX,
          atlasY: cursorY,
          tileW: tileW,
          tileH: tileH
        )
      )
      compToTile[op.compIdx] = tileIdx
      cursorX += tileW + tileGutterPx
      shelfH = max(shelfH, tileH)
    }
    return MetalAtlasPackResult(atlasDim: atlasDim, tiles: tiles, compToTile: compToTile, hasOverflow: hasOverflow)
  }
}
