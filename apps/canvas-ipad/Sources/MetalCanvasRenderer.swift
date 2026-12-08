import MetalKit
import simd

private let floatsPerInstance = 12
private let floatsPerDrawOp = 8
private let drawOpRect = 0
private let drawOpInk = 1
private let drawOpGlyph = 2
private let drawOpImage = 3
private let idlePauseDelaySec: CFTimeInterval = 0.22

/// Demand-driven 120Hz Metal renderer consuming Rust's aligned GPU buffers directly.
/// Uses z-ordered offscreen transparency-layer isolation for translucent/dimmed strokes so
/// overlapping SDF capsules never double-blend at joints while keeping 0 overhead for opaque frames.
@MainActor
final class MetalCanvasRenderer: NSObject, MTKViewDelegate {
  private let bridge: CanvasEngineBridge
  private weak var mtkView: MTKView?
  private let device: MTLDevice
  private let library: MTLLibrary
  private let commandQueue: MTLCommandQueue
  private var pipelineFormat: MTLPixelFormat
  private var pipelines: MetalCanvasPipelines
  private var pipelinesByFormat: [MTLPixelFormat: MetalCanvasPipelines] = [:]
  private let slugPass: MetalSlugPass
  private let imagePass: MetalImagePass
  private let strokeAtlas: MetalTranslucentStrokeAtlas
  private let tileAtlas: MetalTileAtlas
  private var hdrPromotion = CanvasHdrPromotionTracker()

  private static let maxInFlightFrames = 3
  private let frameSemaphore = DispatchSemaphore(value: maxInFlightFrames)
  private var frameSlot: Int = 0
  private var rectRing = PrefixTailRingBuffer()
  private var inkRing = PrefixTailRingBuffer()
  private let mainPassDesc = MTLRenderPassDescriptor()
  var predictedInkFloats: [Float] = []
  var hoverPoint: CGPoint?
  var isActivelyInteracting = false

  private static let perfPublishIntervalSec: CFTimeInterval = 0.25
  private static let perfPublishInteractingSec: CFTimeInterval = 0.50

  private let perfTracker = MetalPerfTracker()
  private var displayLinkDriver: CanvasDisplayLinkDriver?
  private var semDropCount: Int = 0
  private var lastActivityTime: CFTimeInterval = CACurrentMediaTime()
  private var lastEdrHeadroom: Float = 1.0
  private var edrSettleUntil: CFTimeInterval = 0
  private var fpsWindowStart: CFTimeInterval = 0
  private var fpsFrameCount: Int = 0
  private var prepAccumMs: Double = 0
  private var seenPerfResetToken: Int = 0

  init?(
    mtkView: MTKView,
    bridge: CanvasEngineBridge,
    blobCache: BlobCache = .shared,
    pdfRasterizer: PdfRasterizer = .shared
  ) {
    guard
      let device = mtkView.device,
      let queue = device.makeCommandQueue(),
      let library = device.makeDefaultLibrary()
    else {
      return nil
    }
    self.bridge = bridge
    self.mtkView = mtkView
    self.device = device
    self.library = library
    self.commandQueue = queue

    let pixelFormat = mtkView.colorPixelFormat
    let redrawRelay = ImageRedrawRelay()
    guard let sPass = MetalSlugPass(device: device, library: library, pixelFormat: pixelFormat),
      let pass = MetalImagePass(
        device: device, library: library, pixelFormat: pixelFormat,
        blobCache: blobCache, pdfRasterizer: pdfRasterizer,
        onNeedsRedraw: { redrawRelay.fire?() },
        onAssetStatusChange: { sha256, pageIndex, status in redrawRelay.fireStatus?(sha256, pageIndex, status) }
      ),
      let initialPipelines = MetalCanvasPipelines(device: device, library: library, pixelFormat: pixelFormat)
    else { return nil }
    self.pipelineFormat = pixelFormat
    self.pipelines = initialPipelines
    self.pipelinesByFormat[pixelFormat] = initialPipelines
    self.slugPass = sPass
    self.imagePass = pass
    self.strokeAtlas = MetalTranslucentStrokeAtlas(device: device, pixelFormat: pixelFormat)
    self.tileAtlas = MetalTileAtlas(device: device, pixelFormat: pixelFormat)
    super.init()
    bridge.setTilePoolCapacity(UInt32(tileAtlas.capacity))
    redrawRelay.fire = { [weak self] in self?.markActive() }
    redrawRelay.fireStatus = { [weak bridge] sha256, pageIndex, status in
      bridge?.setMediaAssetStatus(sha256: sha256, pageIndex: pageIndex, status: status)
    }
    bridge.perfIssueContextProvider = { [weak self] in self?.perfTracker.formatIssueContext() }
    bridge.liveWidgetTileBridge.onUpload = { [weak pass] id, img, uv in pass?.uploadLiveWidgetTile(nodeId: id, cgImage: img, uvRect: uv) }
    bridge.liveWidgetTileBridge.onRetain = { [weak pass] ids in pass?.retainLiveWidgetTiles(ids) }
    pass.setSnapshotDataUrlFetcher { [weak bridge] tid in bridge?.imageAssetDataUrl(forTextureId: tid) }
    bridge.setHtmlInCanvasEnabled(true)
    mtkView.isPaused = true
    displayLinkDriver = CanvasDisplayLinkDriver(
      metalLayer: mtkView.layer as? CAMetalLayer,
      onDrawable: { [weak self] drawable in self?.drawMetalDrawable(drawable) }
    )
  }

  func invalidate() {
    bridge.logoBackdrop.cancelTrailing(); displayLinkDriver?.invalidate(); displayLinkDriver = nil
  }

  /// Record the hardware input timestamp (`UIEvent.timestamp`) and active gesture for input-to-frame latency.
  func noteInput(timestamp: CFTimeInterval, gesture: String) {
    perfTracker.noteInput(timestamp: timestamp, gesture: gesture)
  }

  /// Wake the 120Hz display loop immediately on any touch, hover, gesture, or UI command.
  func markActive() {
    let now = CACurrentMediaTime()
    lastActivityTime = now
    if let screen = mtkView?.window?.screen,
      screen.potentialEDRHeadroom > screen.currentEDRHeadroom + 0.05
    {
      edrSettleUntil = max(edrSettleUntil, now + 0.85)
    }
    if let driver = displayLinkDriver, driver.isPaused {
      driver.wake()
      bridge.resetPresenceStepClock()
      fpsWindowStart = 0; fpsFrameCount = 0; prepAccumMs = 0
      perfTracker.noteWakeFromIdle()
      if bridge.isIdle {
        DispatchQueue.main.async { [weak self] in
          guard let self, self.displayLinkDriver?.isPaused == false, self.bridge.isIdle else { return }
          self.bridge.isIdle = false
        }
      }
    }
  }

  func mtkView(_ view: MTKView, drawableSizeWillChange size: CGSize) {
    markActive()
  }

  func draw(in view: MTKView) {
    renderFrame(in: view, preacquiredDrawable: nil)
  }

  private func drawMetalDrawable(_ drawable: any CAMetalDrawable) {
    guard let view = mtkView else { return }
    renderFrame(in: view, preacquiredDrawable: drawable)
  }

  private func syncPipelineFormat(to format: MTLPixelFormat) {
    guard format != pipelineFormat else { return }
    guard let target = pipelinesByFormat[format] ?? MetalCanvasPipelines(device: device, library: library, pixelFormat: format) else { return }
    pipelinesByFormat[format] = target; pipelineFormat = format; pipelines = target
    slugPass.setTargetPixelFormat(format); imagePass.setTargetPixelFormat(format)
    strokeAtlas.setTargetPixelFormat(format)
    if tileAtlas.setTargetPixelFormat(format) { bridge.invalidateTilePool() }
  }

  private func renderFrame(in view: MTKView, preacquiredDrawable: (any CAMetalDrawable)?) {
    let bounds = view.bounds
    guard bounds.width > 0, bounds.height > 0 else { return }

    let isDark = view.traitCollection.userInterfaceStyle == .dark
    bridge.isInteractingForFrameBudget = isActivelyInteracting
    displayLinkDriver?.setInteracting(isActivelyInteracting)
    let t0 = CACurrentMediaTime()
    let frame = bridge.prepareFrame(
      viewportW: bounds.width, viewportH: bounds.height, dpr: Double(view.contentScaleFactor), isDark: isDark
    )
    let tPrep = CACurrentMediaTime()
    let prepMs = (tPrep - t0) * 1000.0
    guard frameSemaphore.wait(timeout: .now() + .milliseconds(4)) == .success else {
      semDropCount &+= 1; return
    }
    let tSem = CACurrentMediaTime()
    var committed = false
    defer { if !committed { frameSemaphore.signal() } }
    guard let drawable = preacquiredDrawable ?? view.currentDrawable,
      drawable.texture.width > 0, drawable.texture.height > 0,
      let cmdBuf = commandQueue.makeCommandBuffer()
    else { return }
    let targetFormat = drawable.texture.pixelFormat
    syncPipelineFormat(to: targetFormat)
    let tDrw = CACurrentMediaTime()
    let slot = frameSlot
    frameSlot = (frameSlot + 1) % Self.maxInFlightFrames
    let isLinearTarget = CanvasSurfaceMode.from(pixelFormat: targetFormat).isLinear
    let edrHeadroom = Float(max(1.0, view.window?.screen.currentEDRHeadroom ?? 1.0))
    if abs(edrHeadroom - lastEdrHeadroom) > 0.005 {
      lastEdrHeadroom = edrHeadroom; lastActivityTime = t0
    }
    var uniforms = CameraUniforms(
      origin: SIMD2<Float>(Float(frame.origin_x), Float(frame.origin_y)),
      viewport: SIMD2<Float>(Float(bounds.width), Float(bounds.height)),
      zoom: Float(frame.zoom), dpr: Float(view.contentScaleFactor),
      isDark: isDark ? 1.0 : 0.0, isLinear: isLinearTarget ? 3.0 : 2.0,
      anchorOffsetRel: SIMD2<Float>(frame.anchor_offset_rel_x, frame.anchor_offset_rel_y)
    )
    if frame.pending_tile_bake_count > 0 {
      encodePendingTileBakes(cmdBuf: cmdBuf, count: Int(frame.pending_tile_bake_count), isLinearTarget: isLinearTarget, edrHeadroom: edrHeadroom, frameSlot: slot)
    }
    let mainSlot = slot * 3 + 2
    let uploadedInk = uploadInkBuffer(frame: frame, slot: mainSlot, includePredicted: true)
    if let inkBuf = uploadedInk?.buf {
      strokeAtlas.prepare(frame: frame, uniforms: uniforms, slotIndex: mainSlot)
      strokeAtlas.encodePrePass(cmdBuf: cmdBuf, uniforms: &uniforms, inkBuf: inkBuf, slotIndex: mainSlot, pipelines: pipelines)
    } else {
      strokeAtlas.resetFrame()
    }
    mainPassDesc.colorAttachments[0].texture = drawable.texture
    mainPassDesc.colorAttachments[0].loadAction = .dontCare; mainPassDesc.colorAttachments[0].storeAction = .store
    defer { mainPassDesc.colorAttachments[0].texture = nil }
    guard var enc = cmdBuf.makeRenderCommandEncoder(descriptor: mainPassDesc) else { return }
    let sem = frameSemaphore
    let gpuBox = perfTracker.gpuDurationBox
    cmdBuf.addCompletedHandler { buf in
      if buf.status == .error { gpuBox.recordError(buf.error?.localizedDescription ?? "Metal command buffer error") }
      let gpuSec = buf.gpuEndTime - buf.gpuStartTime
      if gpuSec > 0 && gpuSec < 1.0 { gpuBox.store(gpuSec * 1000.0) }
      sem.signal()
    }

    enc.setRenderPipelineState(pipelines.grid)
    enc.setVertexBytes(&uniforms, length: MemoryLayout<CameraUniforms>.stride, index: 0)
    enc.setFragmentBytes(&uniforms, length: MemoryLayout<CameraUniforms>.stride, index: 0)
    enc.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
    tileAtlas.encodeComposite(enc: enc, uniforms: &uniforms, frame: frame, slotIndex: slot, pipelines: pipelines)

    let imgMs = encodeDrawOps(
      cmdBuf: cmdBuf, drawableTex: drawable.texture, enc: &enc,
      uniforms: &uniforms, frame: frame, uploadedInk: uploadedInk, edrHeadroom: edrHeadroom, slotIndex: mainSlot, isTileBake: false
    )
    encodeReticleIfVisible(enc: enc, uniforms: &uniforms, frame: frame)
    enc.endEncoding()
    cmdBuf.present(drawable)
    committed = true
    cmdBuf.commit()
    let desiredMode = hdrPromotion.desiredMode(
      current: CanvasSurfaceMode.from(pixelFormat: view.colorPixelFormat),
      hasVisibleHdr: imagePass.hasVisibleHdr,
      now: t0
    )
    if desiredMode != CanvasSurfaceMode.from(pixelFormat: view.colorPixelFormat) {
      desiredMode.apply(to: view)
      lastActivityTime = t0
    }
    let tEnc = CACurrentMediaTime()
    bridge.logoBackdrop.sampleIfDue(
      now: t0, frame: frame, isDark: isDark, imagePass: imagePass,
      isInteracting: isActivelyInteracting
    ) { [weak self] in self?.markActive() }
    let tDone = CACurrentMediaTime()
    let maxHz = max(60, view.window?.screen.maximumFramesPerSecond ?? view.preferredFramesPerSecond)
    let phases = MetalFramePhaseTimings(
      semMs: (tSem - tPrep) * 1000.0, drwMs: (tDrw - tSem) * 1000.0, imgMs: imgMs,
      encMs: max(0.0, (tEnc - tDrw) * 1000.0 - imgMs), lumMs: (tDone - tEnc) * 1000.0,
      dispMs: displayLinkDriver?.lastTargetDeltaMs ?? 8.33,
      ops: Int(frame.draw_op_float_len) / floatsPerDrawOp, quads: Int(frame.image_quad_float_len) / MetalImagePass.floatsPerQuad,
      semDrops: semDropCount, maxHz: maxHz, lowPower: ProcessInfo.processInfo.isLowPowerModeEnabled, interacting: isActivelyInteracting
    )
    semDropCount = 0
    recordFrameMetrics(now: t0, prepMs: prepMs, cpuEncodeMs: (tDone - t0) * 1000.0, zoom: Double(frame.zoom), preferredFps: maxHz, phases: phases)

    let edrSettling = t0 < edrSettleUntil
    if !isActivelyInteracting && !edrSettling && (t0 - lastActivityTime) >= idlePauseDelaySec {
      displayLinkDriver?.pause()
      if bridge.isPerfHudActive { publishFrameGapSnapshot() }
      perfTracker.flushBeaconIfReady(boardId: bridge.boardId, now: t0)
      if !bridge.isIdle { bridge.isIdle = true }
      if bridge.fps != 0 { bridge.fps = 0 }
    }
  }

  private func encodePendingTileBakes(
    cmdBuf: MTLCommandBuffer, count: Int, isLinearTarget: Bool, edrHeadroom: Float, frameSlot: Int
  ) {
    for b in 0..<min(count, MetalTileAtlas.maxBakePerFrame) {
      let bake = bridge.prepareTileBakeFrame(b)
      guard bake.valid else { continue }
      var bakeUniforms = MetalTileAtlas.bakeUniforms(for: bake, isLinearTarget: isLinearTarget)
      let bakeSlot = frameSlot * 3 + b
      if Int(bake.tile_composite_float_len) >= MetalTileAtlas.floatsPerQuad {
        tileAtlas.encodeDownsample(
          cmdBuf: cmdBuf,
          uniforms: &bakeUniforms,
          bake: bake,
          slotIndex: bakeSlot,
          pipelines: pipelines
        )
        continue
      }
      guard let layerTex = tileAtlas.layerView(for: Int(bake.layer)) else { continue }
      let bakeFrame = MetalTileAtlas.frameView(from: bake)
      let bakeInk = uploadInkBuffer(frame: bakeFrame, slot: bakeSlot, includePredicted: false)
      if let inkBuf = bakeInk?.buf {
        strokeAtlas.prepare(frame: bakeFrame, uniforms: bakeUniforms, slotIndex: bakeSlot)
        strokeAtlas.encodePrePass(cmdBuf: cmdBuf, uniforms: &bakeUniforms, inkBuf: inkBuf, slotIndex: bakeSlot, pipelines: pipelines)
      } else {
        strokeAtlas.resetFrame()
      }
      guard var tileEnc = tileAtlas.makeBakePassEncoder(cmdBuf: cmdBuf, layerTex: layerTex) else { continue }
      encodeDrawOps(
        cmdBuf: cmdBuf, drawableTex: layerTex, enc: &tileEnc,
        uniforms: &bakeUniforms, frame: bakeFrame, uploadedInk: bakeInk, edrHeadroom: edrHeadroom, slotIndex: bakeSlot, isTileBake: true
      )
      tileEnc.endEncoding()
    }
  }

  private func uploadRectBuffer(frame: CanvasFrameView, slot: Int) -> MTLBuffer? {
    guard Int(frame.rect_float_len) / floatsPerInstance > 0 else { return nil }
    return rectRing.upload(
      device: device, slot: slot, ptr: frame.rect_ptr,
      baseFloats: Int(frame.rect_float_len), staticFloats: Int(frame.static_rect_float_len),
      staticEpoch: frame.static_epoch
    )
  }

  private func uploadInkBuffer(frame: CanvasFrameView, slot: Int, includePredicted: Bool) -> (buf: MTLBuffer, baseSegs: Int, predSegs: Int)? {
    let baseInkFloats = Int(frame.ink_float_len)
    let pred = includePredicted ? predictedInkFloats : []
    guard (baseInkFloats + pred.count) / floatsPerInstance > 0,
      let buf = inkRing.upload(
        device: device, slot: slot, ptr: frame.ink_ptr,
        baseFloats: baseInkFloats, staticFloats: Int(frame.static_ink_float_len),
        staticEpoch: frame.static_epoch, extraTail: pred
      )
    else { return nil }
    return (buf, baseInkFloats / floatsPerInstance, pred.count / floatsPerInstance)
  }

  @discardableResult
  private func encodeDrawOps(
    cmdBuf: MTLCommandBuffer, drawableTex: MTLTexture, enc: inout MTLRenderCommandEncoder,
    uniforms: inout CameraUniforms, frame: CanvasFrameView,
    uploadedInk: (buf: MTLBuffer, baseSegs: Int, predSegs: Int)?, edrHeadroom: Float, slotIndex: Int, isTileBake: Bool
  ) -> Double {
    let uploadedRectBuf = uploadRectBuffer(frame: frame, slot: slotIndex)
    slugPass.prepareFrame(frame: frame, slotIndex: slotIndex)
    let tImg0 = CACurrentMediaTime()
    let imageAssets: [CanvasImageAssetDescriptor] =
      (frame.image_assets_epoch > 0 || frame.image_quad_float_len > 0)
      ? (isTileBake ? bridge.tileBakeImageAssets() : bridge.imageAssets(forEpoch: frame.image_assets_epoch))
      : []
    imagePass.prepareFrame(frame: frame, assets: imageAssets, slotIndex: slotIndex)
    let imgMs = (CACurrentMediaTime() - tImg0) * 1000.0

    let opCount = Int(frame.draw_op_float_len) / floatsPerDrawOp
    var boundKind = -1
    if opCount > 0, let opPtr = frame.draw_op_ptr {
      var opIdx = 0
      var compIdx = 0
      while opIdx < opCount {
        let base = opIdx * floatsPerDrawOp
        let kind = Int(opPtr[base].rounded())
        let start = Int(opPtr[base + 1].rounded())
        let count = Int(opPtr[base + 2].rounded())
        let opacity = opPtr[base + 3]
        guard count > 0 else { opIdx += 1; continue }

        if kind == drawOpRect, let rBuf = uploadedRectBuf {
          if boundKind != drawOpRect {
            enc.setRenderPipelineState(pipelines.rect); enc.setVertexBytes(&uniforms, length: MemoryLayout<CameraUniforms>.stride, index: 0)
            enc.setVertexBuffer(rBuf, offset: 0, index: 1); boundKind = drawOpRect
          }
          enc.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 6, instanceCount: count, baseInstance: start)
        } else if kind == drawOpInk, let iBuf = uploadedInk?.buf {
          if opacity >= 0.999 {
            if boundKind != drawOpInk {
              enc.setRenderPipelineState(pipelines.ink); enc.setVertexBytes(&uniforms, length: MemoryLayout<CameraUniforms>.stride, index: 0)
              enc.setVertexBuffer(iBuf, offset: 0, index: 1); boundKind = drawOpInk
            }
            enc.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 6, instanceCount: count, baseInstance: start)
          } else {
            let tileIdx = strokeAtlas.tileIndex(for: compIdx)
            if tileIdx == MetalStrokeAtlasPack.tileOffscreen {
              compIdx += 1; opIdx += 1; continue
            }
            if let run = MetalStrokeAtlasPack.coalesceCompositeRun(
              opPtr: opPtr, opCount: opCount, startOpIdx: opIdx, startCompIdx: compIdx, compToTile: strokeAtlas.compToTile
            ) {
              strokeAtlas.encodeInlineComposite(enc: enc, firstTile: run.firstTile, count: run.tileCount, slotIndex: slotIndex, pipelines: pipelines)
              boundKind = -1; opIdx = run.nextOpIdx; compIdx = run.nextCompIdx; continue
            }
            let vp = MetalAtlasViewport(
              widthPt: uniforms.viewport.x, heightPt: uniforms.viewport.y,
              dpr: uniforms.dpr, zoom: uniforms.zoom, anchorOffsetRel: uniforms.anchorOffsetRel
            )
            if let b = MetalStrokeAtlasPack.projectDrawOpBounds(
              rawMin: SIMD2<Float>(opPtr[base + 4], opPtr[base + 5]),
              rawMax: SIMD2<Float>(opPtr[base + 6], opPtr[base + 7]),
              viewport: vp
            ) {
              strokeAtlas.encodeOverflowFallback(
                cmdBuf: cmdBuf, drawableTex: drawableTex, enc: &enc, uniforms: &uniforms, inkBuf: iBuf,
                pipelines: pipelines, startSeg: start, segCount: count, opacity: opacity, bounds: b
              )
              boundKind = -1
            }
            compIdx += 1
          }
        } else if kind == drawOpGlyph {
          withUnsafeBytes(of: uniforms) { u in
            if let p = u.baseAddress { slugPass.encode(enc: enc, uniformsBytes: p, uniformsLength: u.count, startGlyph: start, glyphCount: count) }
          }
          boundKind = -1
        } else if kind == drawOpImage {
          withUnsafeBytes(of: uniforms) { u in
            if let p = u.baseAddress { imagePass.encode(enc: enc, uniformsBytes: p, uniformsLength: u.count, startQuad: start, quadCount: count, displayHeadroom: edrHeadroom) }
          }
          boundKind = -1
        }
        opIdx += 1
      }
    }

    if let ink = uploadedInk, ink.predSegs > 0 {
      var predUniforms = uniforms
      predUniforms.anchorOffsetRel = .zero
      enc.setRenderPipelineState(pipelines.ink)
      enc.setVertexBytes(&predUniforms, length: MemoryLayout<CameraUniforms>.stride, index: 0)
      enc.setVertexBuffer(ink.buf, offset: 0, index: 1)
      enc.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 6, instanceCount: ink.predSegs, baseInstance: ink.baseSegs)
    }
    return imgMs
  }

  private func encodeReticleIfVisible(enc: MTLRenderCommandEncoder, uniforms: inout CameraUniforms, frame: CanvasFrameView) {
    guard let pt = hoverPoint else { return }
    let mode = CanvasToolMode(rawValue: frame.tool_mode) ?? .select
    guard mode.isInkLike || mode == .eraser else { return }
    let kind: Float = mode.isInkLike ? 1.0 : 2.0
    let radiusPt: Float = mode.isInkLike ? max(frame.active_pen_width * 0.45 * Float(frame.zoom), 2.0) : max(frame.active_eraser_radius, 4.0)
    var reticle = ReticleUniforms(
      posPt: SIMD2<Float>(Float(pt.x), Float(pt.y)), radiusPt: radiusPt, kind: kind,
      color: SIMD4<Float>(frame.active_color_r, frame.active_color_g, frame.active_color_b, frame.active_color_a)
    )
    enc.setRenderPipelineState(pipelines.reticle)
    enc.setVertexBytes(&uniforms, length: MemoryLayout<CameraUniforms>.stride, index: 0)
    enc.setVertexBytes(&reticle, length: MemoryLayout<ReticleUniforms>.stride, index: 1)
    enc.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 6)
  }

  private func recordFrameMetrics(
    now: CFTimeInterval, prepMs: Double, cpuEncodeMs: Double, zoom: Double, preferredFps: Int, phases: MetalFramePhaseTimings? = nil
  ) {
    if bridge.perfResetToken != seenPerfResetToken {
      seenPerfResetToken = bridge.perfResetToken
      perfTracker.reset()
      fpsWindowStart = 0; fpsFrameCount = 0; prepAccumMs = 0
    }
    perfTracker.recordFrame(now: now, prepMs: prepMs, cpuEncodeMs: cpuEncodeMs, zoom: zoom, preferredFps: preferredFps, phases: phases)
    if fpsWindowStart == 0 { fpsWindowStart = now }
    fpsFrameCount += 1
    prepAccumMs += prepMs
    let elapsed = now - fpsWindowStart
    let publishInterval = isActivelyInteracting ? Self.perfPublishInteractingSec : Self.perfPublishIntervalSec
    if elapsed >= publishInterval {
      if bridge.isPerfHudActive {
        let nextFps = min(240, Int((Double(fpsFrameCount) / elapsed).rounded()))
        if bridge.fps != nextFps { bridge.fps = nextFps }
        bridge.rustPrepMs = prepAccumMs / Double(max(fpsFrameCount, 1))
        publishFrameGapSnapshot()
      }
      fpsWindowStart = now; fpsFrameCount = 0; prepAccumMs = 0
    }
  }

  private func publishFrameGapSnapshot() {
    bridge.applyPerfHudSnapshot(perfTracker.hudSnapshot())
  }
}
