import Metal
import MetalKit
import XCTest
@testable import CanvasIPad

private struct TestCameraUniforms {
  var origin: SIMD2<Float>
  var viewport: SIMD2<Float>
  var zoom: Float
  var dpr: Float
  var isDark: Float
  var isLinear: Float = 0
  var anchorOffsetRel: SIMD2<Float> = .zero
  var pad: SIMD2<Float> = .zero
}

@MainActor
final class TrackATests: XCTestCase {
  func testBundledFontsRegistrationAndSessionLifecycle() throws {
    let bridge = CanvasEngineBridge(boardId: "test-track-a-fonts", autoStartSync: false)
    defer { bridge.dispose() }

    let initialInspected = try XCTUnwrap(bridge.inspectViewport())
    XCTAssertGreaterThanOrEqual(
      initialInspected.fontGeneration,
      34,
      "Expected CanvasEngineBridge.init to register 14 voice + 20 KaTeX .ttf fonts"
    )

    // Re-registering identical bundled font bytes must deduplicate cleanly (0 changed).
    let reRegisteredCount = bridge.registerBundledFonts()
    XCTAssertEqual(reRegisteredCount, 0)

    let fontURL = try XCTUnwrap(
      Bundle.main.urls(forResourcesWithExtension: "ttf", subdirectory: nil)?
        .sorted { $0.lastPathComponent < $1.lastPathComponent }
        .first,
      "Expected at least one bundled .ttf font in Bundle.main"
    )
    let fontData = try Data(contentsOf: fontURL)
    let didRegisterCustom = bridge.registerFont(key: "test-custom-font", data: fontData)
    XCTAssertTrue(didRegisterCustom)

    let afterInspected = try XCTUnwrap(bridge.inspectViewport())
    XCTAssertEqual(afterInspected.fontGeneration, initialInspected.fontGeneration + 1)
  }

  func testEmojiRendersVectorSlugGlyphs() throws {
    let bridge = CanvasEngineBridge(boardId: "test-track-a-emoji", autoStartSync: false)
    defer { bridge.dispose() }

    let initialInspected = try XCTUnwrap(bridge.inspectViewport())
    XCTAssertGreaterThanOrEqual(initialInspected.fontGeneration, 35)
    XCTAssertNotNil(
      Bundle.main.url(forResource: "NotoEmoji-VariableFont_wght", withExtension: "ttf"),
      "Expected vector NotoEmoji-VariableFont_wght.ttf in Bundle.main"
    )

    bridge.createCardCentered(viewportW: 1024, viewportH: 768)
    let session = try XCTUnwrap(bridge.editSession)
    let text = "🚀🔥"
    bridge.applyTextSplice(
      nodeId: session.node_id,
      start: 0,
      delLen: 0,
      insert: text,
      nextCaret: text.utf16.count
    )
    bridge.endEditing()

    let snap = bridge.prepareFrameSnapshot(viewportW: 1024, viewportH: 768, dpr: 2.0, isDark: false)
    let glyphCount = snap.glyphs.count / 16
    let slugCurveCount = snap.slugCurves.count / 8
    XCTAssertEqual(glyphCount, 2, "Expected 2 vector emoji glyphs for 🚀🔥")
    XCTAssertGreaterThan(slugCurveCount, 0, "Expected non-zero Slug curves for vector emoji")
  }

  func testCardEditLifecycleAndInspectViewport() throws {
    let bridge = CanvasEngineBridge(boardId: "test-track-a-edit", autoStartSync: false)
    defer { bridge.dispose() }

    bridge.createCardCentered(viewportW: 1024, viewportH: 768)
    let session = try XCTUnwrap(bridge.editSession)
    XCTAssertEqual(bridge.inspectViewport()?.cards.first?.isEditing, true)

    let markdown = "# Title\n\n$E = mc^2$"
    bridge.applyTextSplice(
      nodeId: session.node_id,
      start: 0,
      delLen: 0,
      insert: markdown,
      nextCaret: markdown.utf16.count
    )
    bridge.endEditing()
    XCTAssertNil(bridge.editSession)

    let inspected = try XCTUnwrap(bridge.inspectViewport())
    XCTAssertEqual(inspected.cards.count, 1)
    let card = try XCTUnwrap(inspected.cards.first)
    XCTAssertFalse(card.isEditing)
    XCTAssertGreaterThan(card.width, 0)
    XCTAssertGreaterThan(card.height, 0)
    XCTAssertTrue(card.runs.contains { $0.kind == "heading" || $0.kind == "prose" })
    XCTAssertTrue(card.runs.contains { $0.kind == "math" })
    for run in card.runs {
      XCTAssertTrue(run.left.isFinite && run.top.isFinite && run.right.isFinite && run.bottom.isFinite)
      XCTAssertGreaterThanOrEqual(run.right, run.left)
      XCTAssertGreaterThanOrEqual(run.bottom, run.top)
    }
  }

  func testToggleLockMediaViaEngineAndSelectionOverlay() throws {
    let bridge = CanvasEngineBridge(boardId: "test-track-a-lock", autoStartSync: false)
    defer { bridge.dispose() }

    let sha = String(repeating: "a", count: 64)
    let created = bridge.createMedia(
      items: [
        CanvasMediaCreateItem(
          source: .image(blob: sha, mime: "image/png"),
          width: 320,
          height: 240
        )
      ],
      screenPoint: CGPoint(x: 400, y: 300)
    )
    XCTAssertEqual(created.count, 1)
    XCTAssertEqual(bridge.mediaLockState, .unlocked)
    XCTAssertEqual(bridge.selectionOverlay.active_media_lock, false)
    XCTAssertEqual(bridge.inspectViewport()?.media.first?.isLocked, false)

    bridge.runAction(id: "arrange.toggle_lock", viewportW: 1024, viewportH: 768)
    XCTAssertEqual(bridge.mediaLockState, .locked)
    XCTAssertEqual(bridge.selectionOverlay.active_media_lock, true)
    XCTAssertEqual(bridge.inspectViewport()?.media.first?.isLocked, true)

    bridge.runAction(id: "arrange.toggle_lock", viewportW: 1024, viewportH: 768)
    XCTAssertEqual(bridge.mediaLockState, .unlocked)
    XCTAssertEqual(bridge.selectionOverlay.active_media_lock, false)
    XCTAssertEqual(bridge.inspectViewport()?.media.first?.isLocked, false)

    _ = bridge.prepareFrameSnapshot(viewportW: 1024, viewportH: 768, dpr: 2.0, isDark: false)
    XCTAssertTrue(bridge.canUndo)
    bridge.undo()
    XCTAssertEqual(bridge.mediaLockState, .locked)
    XCTAssertEqual(bridge.inspectViewport()?.media.first?.isLocked, true)

    bridge.redo()
    XCTAssertEqual(bridge.mediaLockState, .unlocked)
    XCTAssertEqual(bridge.inspectViewport()?.media.first?.isLocked, false)
  }

  func testDrawOpsAndSlugBufferDecoding() throws {
    let bridge = CanvasEngineBridge(boardId: "test-track-a-slug", autoStartSync: false)
    defer { bridge.dispose() }

    bridge.createCardCentered(viewportW: 1024, viewportH: 768)
    let session = try XCTUnwrap(bridge.editSession)
    let text = "Hello Slug $\\frac{1}{2}$"
    bridge.applyTextSplice(
      nodeId: session.node_id,
      start: 0,
      delLen: 0,
      insert: text,
      nextCaret: text.utf16.count
    )
    bridge.endEditing()

    let snap = bridge.prepareFrameSnapshot(viewportW: 1024, viewportH: 768, dpr: 2.0, isDark: false)
    XCTAssertEqual(snap.drawOps.count % 8, 0)
    XCTAssertEqual(snap.glyphs.count % 16, 0)
    XCTAssertEqual(snap.slugCurves.count % 8, 0)
    XCTAssertGreaterThan(snap.slugCurves.count, 0)

    let totalGlyphs = snap.glyphs.count / 16
    let totalCurves = snap.slugCurves.count / 8
    XCTAssertGreaterThan(totalGlyphs, 0)

    var sawRectOp = false
    var sawGlyphOp = false
    for opIdx in 0..<(snap.drawOps.count / 8) {
      let base = opIdx * 8
      let kind = Int(snap.drawOps[base].rounded())
      let start = Int(snap.drawOps[base + 1].rounded())
      let count = Int(snap.drawOps[base + 2].rounded())
      if kind == 0 && count > 0 {
        sawRectOp = true
      } else if kind == 2 && count > 0 {
        sawGlyphOp = true
        XCTAssertLessThanOrEqual(start + count, totalGlyphs)
      }
    }
    XCTAssertTrue(sawRectOp, "Expected DRAW_OP_RECT for card surface")
    XCTAssertTrue(sawGlyphOp, "Expected DRAW_OP_GLYPH for Slug text/math")

    for gIdx in 0..<totalGlyphs {
      let base = gIdx * 16
      let bandOffset = Int(snap.glyphs[base + 14].bitPattern & 0x007f_ffff)
      let bandMeta = snap.glyphs[base + 15].bitPattern
      let hBands = Int(bandMeta & 0xff)
      let vBands = Int((bandMeta >> 8) & 0xff)
      XCTAssertGreaterThan(hBands, 0)
      XCTAssertGreaterThan(vBands, 0)
      let headerWords = (hBands + vBands) * 2
      XCTAssertLessThanOrEqual(bandOffset + headerWords, snap.slugBands.count)

      for bandIdx in 0..<(hBands + vBands) {
        let entryBase = bandOffset + bandIdx * 2
        let listOffset = Int(snap.slugBands[entryBase])
        let curveCount = Int(snap.slugBands[entryBase + 1])
        XCTAssertLessThanOrEqual(listOffset + curveCount, snap.slugBands.count)
        for c in 0..<curveCount {
          let curveIdx = Int(snap.slugBands[listOffset + c])
          XCTAssertLessThan(curveIdx, totalCurves)
        }
      }
    }
  }

  func testMetalSlugPassAndRendererInitialization() throws {
    guard
      let device = MTLCreateSystemDefaultDevice(),
      let library = try? device.makeDefaultLibrary(bundle: Bundle(for: CanvasEngineBridge.self)),
      let commandQueue = device.makeCommandQueue()
    else {
      throw XCTSkip("Metal device/library unavailable in simulator environment")
    }

    let bridge = CanvasEngineBridge(boardId: "test-track-a-metal", autoStartSync: false)
    defer { bridge.dispose() }

    bridge.createCardCentered(viewportW: 800, viewportH: 600)
    let session = try XCTUnwrap(bridge.editSession)
    let text = "Metal Slug $\\sqrt{x^2 + y^2}$"
    bridge.applyTextSplice(
      nodeId: session.node_id,
      start: 0,
      delLen: 0,
      insert: text,
      nextCaret: text.utf16.count
    )
    bridge.endEditing()

    let slugPass = try XCTUnwrap(
      MetalSlugPass(device: device, library: library, pixelFormat: .bgra8Unorm)
    )
    let mtkView = MTKView(frame: CGRect(x: 0, y: 0, width: 800, height: 600), device: device)
    mtkView.colorPixelFormat = .bgra8Unorm
    let renderer = try XCTUnwrap(MetalCanvasRenderer(mtkView: mtkView, bridge: bridge))
    _ = renderer

    let snap = bridge.prepareSlugPass(slugPass, viewportW: 800, viewportH: 600, dpr: 2.0, isDark: false)
    let stats = slugPass.debugStats()
    XCTAssertNotNil(stats.epoch)
    XCTAssertGreaterThan(stats.glyphCount, 0)
    XCTAssertGreaterThan(stats.curveFloats, 0)
    XCTAssertGreaterThan(stats.bandU32s, 0)

    let texDesc = MTLTextureDescriptor.texture2DDescriptor(
      pixelFormat: .bgra8Unorm,
      width: 64,
      height: 64,
      mipmapped: false
    )
    texDesc.usage = [.renderTarget, .shaderRead]
    texDesc.storageMode = .private
    let targetTex = try XCTUnwrap(device.makeTexture(descriptor: texDesc))

    let rp = MTLRenderPassDescriptor()
    rp.colorAttachments[0].texture = targetTex
    rp.colorAttachments[0].loadAction = .clear
    rp.colorAttachments[0].clearColor = MTLClearColor(red: 1, green: 1, blue: 1, alpha: 1)
    rp.colorAttachments[0].storeAction = .store

    let cmdBuf = try XCTUnwrap(commandQueue.makeCommandBuffer())
    let enc = try XCTUnwrap(cmdBuf.makeRenderCommandEncoder(descriptor: rp))
    var uniforms = TestCameraUniforms(
      origin: SIMD2<Float>(Float(snap.originX), Float(snap.originY)),
      viewport: SIMD2<Float>(800, 600),
      zoom: Float(snap.zoom),
      dpr: 2.0,
      isDark: 0.0
    )
    withUnsafeBytes(of: &uniforms) { raw in
      if let base = raw.baseAddress {
        slugPass.encode(
          enc: enc,
          uniformsBytes: base,
          uniformsLength: raw.count,
          startGlyph: 0,
          glyphCount: stats.glyphCount
        )
      }
    }
    enc.endEncoding()
    cmdBuf.commit()
    cmdBuf.waitUntilCompleted()
    XCTAssertEqual(cmdBuf.status, .completed)
  }

  private func slugCalcRootCode(_ y0: Float, _ y1: Float, _ y2: Float) -> UInt32 {
    let shift: UInt32 = (y0 > 0 ? 2 : 0) | (y1 > 0 ? 4 : 0) | (y2 > 0 ? 8 : 0)
    return (UInt32(0x2E74) >> shift) & 3
  }

  private func slugSolveRootsRef(_ a: Float, _ b: Float, _ c: Float) -> SIMD2<Float> {
    if abs(a) < 1e-5 {
      if abs(b) > 1e-8 {
        let tLin = c / (2.0 * b)
        return SIMD2<Float>(tLin, tLin)
      }
      if abs(a) <= 1e-12 {
        return SIMD2<Float>(0.0, 0.0)
      }
    }
    let disc = b * b - a * c
    if disc < 0.0 {
      let tTan: Float = abs(a) > 1e-12 ? (b / a) : 0.0
      return SIMD2<Float>(tTan, tTan)
    }
    let d = disc.squareRoot()
    if b >= 0.0 {
      let s = b + d
      if s == 0.0 {
        return SIMD2<Float>(0.0, 0.0)
      }
      return SIMD2<Float>(c / s, s / a)
    }
    let s = b - d
    return SIMD2<Float>(s / a, c / s)
  }

  private func slugEvalCurveHCov(
    _ p0: SIMD2<Float>,
    _ p1: SIMD2<Float>,
    _ p2: SIMD2<Float>
  ) -> Float {
    let a = p0 - 2.0 * p1 + p2
    let b = p0 - p1
    let code = slugCalcRootCode(p0.y, p1.y, p2.y)
    if code == 0 { return 0.0 }
    let r = slugSolveRootsRef(a.y, b.y, p0.y)
    var cov: Float = 0.0
    if (code & 1) != 0 {
      let x1 = (a.x * r.x - 2.0 * b.x) * r.x + p0.x
      cov -= min(max(x1 + 0.5, 0.0), 1.0)
    }
    if (code & 2) != 0 {
      let x2 = (a.x * r.y - 2.0 * b.x) * r.y + p0.x
      cov += min(max(x2 + 0.5, 0.0), 1.0)
    }
    return cov
  }

  func testSlugRootSolverEdgeCasesAndWindingSymmetry() {
    let shallow = slugSolveRootsRef(2e-5, 1.0, 1e-4)
    XCTAssertLessThan(abs(shallow.x - 5e-5), 1e-7)

    let horiz = slugSolveRootsRef(-2e-6, 0.0, 1e-6)
    let invSqrt2 = Float(0.5).squareRoot()
    XCTAssertLessThan(abs(horiz.x - invSqrt2), 1e-6)
    XCTAssertLessThan(abs(horiz.y + invSqrt2), 1e-6)
    XCTAssertEqual(slugCalcRootCode(1e-6, 1e-6, -1e-6), 1)

    XCTAssertEqual(slugEvalCurveHCov(SIMD2(0.2, 2.0), SIMD2(0.2, -1.0), SIMD2(0.2, 2.0)), 0.0)

    let up = slugEvalCurveHCov(SIMD2(0.2, 0.0), SIMD2(0.2, 0.5), SIMD2(0.2, 1.0))
    let down = slugEvalCurveHCov(SIMD2(0.2, 1.0), SIMD2(0.2, 0.5), SIMD2(0.2, 0.0))
    XCTAssertGreaterThan(up, 0.0)
    XCTAssertLessThan(abs(up + down), 1e-6)

    let ccw =
      slugEvalCurveHCov(SIMD2(0.1, -1.0), SIMD2(0.3, 0.0), SIMD2(0.1, 1.0))
      + slugEvalCurveHCov(SIMD2(-0.1, 1.0), SIMD2(-0.3, 0.0), SIMD2(-0.1, -1.0))
    let cw =
      slugEvalCurveHCov(SIMD2(0.1, 1.0), SIMD2(0.3, 0.0), SIMD2(0.1, -1.0))
      + slugEvalCurveHCov(SIMD2(-0.1, -1.0), SIMD2(-0.3, 0.0), SIMD2(-0.1, 1.0))
    XCTAssertGreaterThan(ccw, 0.0)
    XCTAssertLessThan(abs(ccw + cw), 1e-6)
  }
}
