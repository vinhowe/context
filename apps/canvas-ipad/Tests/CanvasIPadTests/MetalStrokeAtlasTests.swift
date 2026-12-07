import Metal
import XCTest
import simd

@testable import CanvasIPad

final class MetalStrokeAtlasTests: XCTestCase {
  private func makeOp(
    kind: Int,
    start: Int,
    count: Int,
    opacity: Float,
    minX: Float = 10,
    minY: Float = 10,
    maxX: Float = 110,
    maxY: Float = 60
  ) -> [Float] {
    [Float(kind), Float(start), Float(count), opacity, minX, minY, maxX, maxY]
  }

  func testUniformStructLayoutsMatchMetalShaders() {
    XCTAssertEqual(MemoryLayout<CameraUniforms>.stride, 48)
    XCTAssertEqual(MemoryLayout<AtlasTileUniform>.stride, 32)
    XCTAssertEqual(MemoryLayout<AtlasTileUniform>.alignment, 8)
    XCTAssertEqual(MemoryLayout<CompositeEntry>.stride, 48)
    XCTAssertEqual(MemoryLayout<CompositeEntry>.alignment, 8)
  }

  func testProjectDrawOpBoundsAppliesAnchorOffsetAndZoom() {
    let vp = MetalAtlasViewport(
      widthPt: 1000, heightPt: 800, dpr: 2.0, zoom: 0.5, anchorOffsetRel: SIMD2<Float>(100, -40)
    )
    let projected = MetalStrokeAtlasPack.projectDrawOpBounds(
      rawMin: SIMD2<Float>(20, 60),
      rawMax: SIMD2<Float>(220, 260),
      viewport: vp
    )
    XCTAssertEqual(projected, MetalStrokeBounds(minPt: SIMD2<Float>(60, 10), maxPt: SIMD2<Float>(160, 110)))

    let nonFinite = MetalStrokeAtlasPack.projectDrawOpBounds(
      rawMin: SIMD2<Float>(.infinity, 0),
      rawMax: SIMD2<Float>(100, 100),
      viewport: vp
    )
    XCTAssertNil(nonFinite)
  }

  func testCollectTranslucentInkOpsFiltersAndIndexesSequentially() {
    var ops: [Float] = []
    ops += makeOp(kind: 0, start: 0, count: 4, opacity: 0.5)
    ops += makeOp(kind: 1, start: 0, count: 8, opacity: 1.0)
    ops += makeOp(kind: 1, start: 8, count: 0, opacity: 0.4)
    ops += makeOp(kind: 1, start: 10, count: 5, opacity: 0.35, minX: 12, minY: 20, maxX: 90, maxY: 70)
    ops += makeOp(kind: 2, start: 0, count: 12, opacity: 0.4)
    ops += makeOp(kind: 1, start: 15, count: 7, opacity: 0.6, minX: 40, minY: 50, maxX: 140, maxY: 120)

    let collected = MetalStrokeAtlasPack.collectTranslucentInkOps(opFloats: ops)
    XCTAssertEqual(collected.count, 2)
    XCTAssertEqual(collected[0].compIdx, 0)
    XCTAssertEqual(collected[0].startSeg, 10)
    XCTAssertEqual(collected[0].segCount, 5)
    XCTAssertEqual(collected[0].opacity, 0.35, accuracy: 1e-5)
    XCTAssertEqual(collected[0].bounds.minPt, SIMD2<Float>(12, 20))
    XCTAssertEqual(collected[0].bounds.maxPt, SIMD2<Float>(90, 70))
    XCTAssertEqual(collected[1].compIdx, 1)
    XCTAssertEqual(collected[1].startSeg, 15)
    XCTAssertEqual(collected[1].segCount, 7)
  }

  func testShelfPackProducesDisjointTilesWithGutterAndOffscreenCulling() {
    let viewport = MetalAtlasViewport(widthPt: 1024, heightPt: 768, dpr: 2.0)
    let ops = [
      TranslucentInkOp(
        compIdx: 0, startSeg: 0, segCount: 4, opacity: 0.4,
        bounds: MetalStrokeBounds(minPt: SIMD2<Float>(10, 10), maxPt: SIMD2<Float>(210, 110))
      ),
      TranslucentInkOp(
        compIdx: 1, startSeg: 4, segCount: 3, opacity: 0.4,
        bounds: MetalStrokeBounds(minPt: SIMD2<Float>(-200, -100), maxPt: SIMD2<Float>(-10, -5))
      ),
      TranslucentInkOp(
        compIdx: 2, startSeg: 7, segCount: 6, opacity: 0.4,
        bounds: MetalStrokeBounds(minPt: SIMD2<Float>(.nan, 10), maxPt: SIMD2<Float>(100, 100))
      ),
      TranslucentInkOp(
        compIdx: 3, startSeg: 13, segCount: 5, opacity: 0.5,
        bounds: MetalStrokeBounds(minPt: SIMD2<Float>(300, 100), maxPt: SIMD2<Float>(900, 350))
      ),
    ]
    let packed = MetalStrokeAtlasPack.pack(ops, viewport: viewport)
    XCTAssertEqual(packed.atlasDim, MetalStrokeAtlasPack.initialAtlasDim)
    XCTAssertFalse(packed.hasOverflow)
    XCTAssertEqual(packed.tiles.count, 2)
    XCTAssertEqual(packed.compToTile, [0, MetalStrokeAtlasPack.tileOffscreen, MetalStrokeAtlasPack.tileOffscreen, 1])

    for tile in packed.tiles {
      XCTAssertGreaterThanOrEqual(tile.atlasX, MetalStrokeAtlasPack.tileGutterPx)
      XCTAssertGreaterThanOrEqual(tile.atlasY, MetalStrokeAtlasPack.tileGutterPx)
      XCTAssertLessThanOrEqual(tile.atlasX + tile.tileW + MetalStrokeAtlasPack.tileGutterPx, packed.atlasDim)
      XCTAssertLessThanOrEqual(tile.atlasY + tile.tileH + MetalStrokeAtlasPack.tileGutterPx, packed.atlasDim)
    }
    let a = packed.tiles[0]
    let b = packed.tiles[1]
    let separatedX = a.atlasX + a.tileW + 1 <= b.atlasX || b.atlasX + b.tileW + 1 <= a.atlasX
    let separatedY = a.atlasY + a.tileH + 1 <= b.atlasY || b.atlasY + b.tileH + 1 <= a.atlasY
    XCTAssertTrue(separatedX || separatedY)
  }

  func testShelfPackGrowsFrom2048To4096AndReportsOverflowBeyondMax() {
    let viewport = MetalAtlasViewport(widthPt: 1000, heightPt: 1000, dpr: 2.0)
    // Five 600x600pt (= 1200x1200px) tiles exceed 2048x2048 (fits only 1), but fit in 4096x4096 (3x3 = 9).
    let ops = (0..<5).map { idx in
      TranslucentInkOp(
        compIdx: idx, startSeg: idx * 4, segCount: 4, opacity: 0.4,
        bounds: MetalStrokeBounds(minPt: SIMD2<Float>(0, 0), maxPt: SIMD2<Float>(600, 600))
      )
    }
    let grown = MetalStrokeAtlasPack.pack(ops, viewport: viewport, maxDim: 4096)
    XCTAssertEqual(grown.atlasDim, 4096)
    XCTAssertFalse(grown.hasOverflow)
    XCTAssertEqual(grown.tiles.count, 5)

    // With maxDim capped at 2048, only 1 tile fits and the rest overflow.
    let capped = MetalStrokeAtlasPack.pack(ops, viewport: viewport, maxDim: 2048)
    XCTAssertEqual(capped.atlasDim, 2048)
    XCTAssertTrue(capped.hasOverflow)
    XCTAssertEqual(capped.tiles.count, 1)
    XCTAssertEqual(capped.compToTile[0], 0)
    XCTAssertEqual(capped.compToTile[1], MetalStrokeAtlasPack.tileOverflow)
  }

  func testCoalesceCompositeRunSkipsOffscreenAndStopsAtZOrderBarriers() {
    var ops: [Float] = []
    ops += makeOp(kind: 1, start: 0, count: 4, opacity: 0.4)   // op 0 -> comp 0 -> tile 0
    ops += makeOp(kind: 1, start: 4, count: 0, opacity: 0.4)   // op 1 -> empty (skipped)
    ops += makeOp(kind: 1, start: 4, count: 3, opacity: 0.4)   // op 2 -> comp 1 -> offscreen (skipped)
    ops += makeOp(kind: 1, start: 7, count: 5, opacity: 0.5)   // op 3 -> comp 2 -> tile 1
    ops += makeOp(kind: 1, start: 12, count: 2, opacity: 1.0)  // op 4 -> opaque barrier
    ops += makeOp(kind: 1, start: 14, count: 6, opacity: 0.4)  // op 5 -> comp 3 -> tile 2

    let compToTile = [0, MetalStrokeAtlasPack.tileOffscreen, 1, 2]
    let opCount = ops.count / MetalStrokeAtlasPack.drawOpFloats
    let run = ops.withUnsafeBufferPointer { buf -> MetalCompositeRun? in
      guard let ptr = buf.baseAddress else { return nil }
      return MetalStrokeAtlasPack.coalesceCompositeRun(
        opPtr: ptr, opCount: opCount, startOpIdx: 0, startCompIdx: 0, compToTile: compToTile
      )
    }
    XCTAssertEqual(run, MetalCompositeRun(firstTile: 0, tileCount: 2, nextOpIdx: 4, nextCompIdx: 3))
  }

  @MainActor
  func testMetalInkAtlasPipelineCompilesAndRendersTranslucentStroke() throws {
    guard let device = MTLCreateSystemDefaultDevice(),
      let library = device.makeDefaultLibrary(),
      let queue = device.makeCommandQueue()
    else {
      throw XCTSkip("Metal device unavailable in test environment")
    }
    let pipelines = try XCTUnwrap(
      MetalCanvasPipelines(device: device, library: library, pixelFormat: .bgra8Unorm),
      "MetalCanvasPipelines must compile ink_atlas_vs/ink_atlas_fs and composite_vs/composite_fs"
    )
    let atlas = MetalTranslucentStrokeAtlas(device: device, pixelFormat: .bgra8Unorm)
    let bridge = CanvasEngineBridge(boardId: "test-stroke-atlas", autoStartSync: false)
    defer { bridge.dispose() }
    let emptyFrame = bridge.prepareFrame(viewportW: 512, viewportH: 512, dpr: 2.0, isDark: false)
    let emptyUniforms = CameraUniforms(
      origin: SIMD2<Float>(Float(emptyFrame.origin_x), Float(emptyFrame.origin_y)),
      viewport: SIMD2<Float>(512, 512),
      zoom: Float(emptyFrame.zoom),
      dpr: 2.0,
      isDark: 0.0,
      isLinear: 0.0,
      anchorOffsetRel: SIMD2<Float>(emptyFrame.anchor_offset_rel_x, emptyFrame.anchor_offset_rel_y)
    )
    atlas.prepare(frame: emptyFrame, uniforms: emptyUniforms, slotIndex: 0)
    XCTAssertTrue(atlas.compToTile.isEmpty, "empty board should allocate zero atlas tiles")

    // Draw a real ink stroke, dim it via whole-stroke eraser sweep, then pan slightly so anchorOffsetRel is exercised.
    bridge.setToolMode(.ink)
    bridge.pointerDownUnified(x: 120, y: 120, tsMs: 10, pressure: 0.7)
    bridge.pointerMoveUnifiedBatch([180, 120, 26, 0.7, 240, 120, 42, 0.7])
    bridge.pointerUpUnified(x: 240, y: 120, tsMs: 58, pressure: 0.6)
    bridge.setEraserMode(.wholeStroke)
    bridge.setToolMode(.eraser)
    bridge.pointerDownUnified(x: 175, y: 120, tsMs: 80, pressure: 0.5)
    bridge.pointerMoveUnifiedBatch([185, 120, 96, 0.5])
    // Frame 1: cold load (exact view_world). Pan 1 + Frame 2: expands to 1.5x padded window.
    // Pan 2 + Frame 3: retained cache hit with non-zero anchor_offset_rel.
    _ = bridge.prepareFrame(viewportW: 512, viewportH: 512, dpr: 2.0, isDark: false)
    bridge.pan(dx: 12, dy: 8)
    _ = bridge.prepareFrame(viewportW: 512, viewportH: 512, dpr: 2.0, isDark: false)
    bridge.pan(dx: 12, dy: 8)

    let frame = bridge.prepareFrame(viewportW: 512, viewportH: 512, dpr: 2.0, isDark: false)
    let inkFloats = Int(frame.ink_float_len)
    let inkPtr = try XCTUnwrap(frame.ink_ptr, "expected packed ink segments for dimmed stroke")
    XCTAssertGreaterThan(inkFloats, 0)
    let inkBuf = try XCTUnwrap(
      device.makeBuffer(bytes: inkPtr, length: inkFloats * MemoryLayout<Float>.stride, options: .storageModeShared)
    )

    let viewportPt = SIMD2<Float>(512, 512)
    var uniforms = CameraUniforms(
      origin: SIMD2<Float>(Float(frame.origin_x), Float(frame.origin_y)),
      viewport: viewportPt,
      zoom: Float(frame.zoom),
      dpr: 2.0,
      isDark: 0.0,
      isLinear: 0.0,
      anchorOffsetRel: SIMD2<Float>(frame.anchor_offset_rel_x, frame.anchor_offset_rel_y)
    )
    atlas.prepare(frame: frame, uniforms: uniforms, slotIndex: 0)
    XCTAssertEqual(atlas.tileIndex(for: 0), 0, "dimmed stroke should pack into atlas tile 0")

    let targetDesc = MTLTextureDescriptor.texture2DDescriptor(
      pixelFormat: .bgra8Unorm, width: 1024, height: 1024, mipmapped: false
    )
    targetDesc.usage = [.renderTarget, .shaderRead]
    targetDesc.storageMode = .shared
    let target = try XCTUnwrap(device.makeTexture(descriptor: targetDesc))
    let cmdBuf = try XCTUnwrap(queue.makeCommandBuffer())

    atlas.encodePrePass(cmdBuf: cmdBuf, uniforms: &uniforms, inkBuf: inkBuf, slotIndex: 0, pipelines: pipelines)

    let passDesc = MTLRenderPassDescriptor()
    passDesc.colorAttachments[0].texture = target
    passDesc.colorAttachments[0].loadAction = .clear
    passDesc.colorAttachments[0].storeAction = .store
    passDesc.colorAttachments[0].clearColor = MTLClearColor(red: 0, green: 0, blue: 0, alpha: 0)
    let enc = try XCTUnwrap(cmdBuf.makeRenderCommandEncoder(descriptor: passDesc))
    atlas.encodeInlineComposite(enc: enc, firstTile: 0, count: 1, slotIndex: 0, pipelines: pipelines)
    enc.endEncoding()
    cmdBuf.commit()
    cmdBuf.waitUntilCompleted()
    XCTAssertEqual(cmdBuf.status, .completed)

    // Verify anchorOffsetRel was actually non-zero after pan, and sample the exact panned stroke midpoint at 2x.
    XCTAssertTrue(abs(frame.anchor_offset_rel_x) > 0.5 || abs(frame.anchor_offset_rel_y) > 0.5)
    let midPxX = Int(((180.0 - frame.origin_x) * frame.zoom * 2.0).rounded())
    let midPxY = Int(((120.0 - frame.origin_y) * frame.zoom * 2.0).rounded())
    var pixels = [UInt8](repeating: 0, count: 16 * 16 * 4)
    target.getBytes(
      &pixels,
      bytesPerRow: 16 * 4,
      from: MTLRegionMake2D(midPxX - 8, midPxY - 8, 16, 16),
      mipmapLevel: 0
    )
    let maxAlpha = stride(from: 3, to: pixels.count, by: 4).map { pixels[$0] }.max() ?? 0
    XCTAssertGreaterThan(maxAlpha, 20, "expected composited translucent stroke pixels at stroke midpoint")
    XCTAssertLessThan(maxAlpha, 240, "expected dimmed stroke alpha to remain translucent, not fully opaque")
  }
}
