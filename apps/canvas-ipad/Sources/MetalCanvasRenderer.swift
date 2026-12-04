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
  private let slugPass: MetalSlugPass
  private let imagePass: MetalImagePass
  private var hdrPromotion = CanvasHdrPromotionTracker()

  private static let maxInFlightFrames = 3
  private let frameSemaphore = DispatchSemaphore(value: maxInFlightFrames)
  private var frameSlot: Int = 0
  private var rectBuffers: [MTLBuffer?] = [nil, nil, nil]
  private var inkBuffers: [MTLBuffer?] = [nil, nil, nil]
  private let mainPassDesc = MTLRenderPassDescriptor()
  private let scratchPassDesc = MTLRenderPassDescriptor()
  private let resumePassDesc = MTLRenderPassDescriptor()
  private var scratchTexture: MTLTexture?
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
    self.slugPass = sPass
    self.imagePass = pass
    super.init()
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
    guard format != pipelineFormat,
      let rebuilt = MetalCanvasPipelines(device: device, library: library, pixelFormat: format)
    else { return }
    pipelineFormat = format
    pipelines = rebuilt
    slugPass.setTargetPixelFormat(format)
    imagePass.setTargetPixelFormat(format)
    scratchTexture = nil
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
    mainPassDesc.colorAttachments[0].texture = drawable.texture
    mainPassDesc.colorAttachments[0].loadAction = .dontCare; mainPassDesc.colorAttachments[0].storeAction = .store
    defer { mainPassDesc.colorAttachments[0].texture = nil }
    guard var enc = cmdBuf.makeRenderCommandEncoder(descriptor: mainPassDesc) else { return }
    let tDrw = CACurrentMediaTime()
    let slot = frameSlot
    frameSlot = (frameSlot + 1) % Self.maxInFlightFrames
    let sem = frameSemaphore
    let gpuBox = perfTracker.gpuDurationBox
    cmdBuf.addCompletedHandler { buf in
      if buf.status == .error { gpuBox.recordError(buf.error?.localizedDescription ?? "Metal command buffer error") }
      let gpuSec = buf.gpuEndTime - buf.gpuStartTime
      if gpuSec > 0 && gpuSec < 1.0 { gpuBox.store(gpuSec * 1000.0) }
      sem.signal()
    }

    let isLinearTarget = CanvasSurfaceMode.from(pixelFormat: targetFormat).isLinear
    let edrHeadroom = Float(max(1.0, view.window?.screen.currentEDRHeadroom ?? 1.0))
    if abs(edrHeadroom - lastEdrHeadroom) > 0.005 {
      lastEdrHeadroom = edrHeadroom; lastActivityTime = t0
    }
    var uniforms = CameraUniforms(
      origin: SIMD2<Float>(Float(frame.origin_x), Float(frame.origin_y)),
      viewport: SIMD2<Float>(Float(bounds.width), Float(bounds.height)),
      zoom: Float(frame.zoom), dpr: Float(view.contentScaleFactor),
      isDark: isDark ? 1.0 : 0.0, isLinear: isLinearTarget ? 1.0 : 0.0
    )

    enc.setRenderPipelineState(pipelines.grid)
    enc.setVertexBytes(&uniforms, length: MemoryLayout<CameraUniforms>.stride, index: 0)
    enc.setFragmentBytes(&uniforms, length: MemoryLayout<CameraUniforms>.stride, index: 0)
    enc.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)

    let imgMs = encodeDrawOps(
      cmdBuf: cmdBuf, drawableTex: drawable.texture, enc: &enc,
      uniforms: &uniforms, frame: frame, edrHeadroom: edrHeadroom, slotIndex: slot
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

  private func uploadRectBuffer(frame: CanvasFrameView, slot: Int) -> MTLBuffer? {
    let rectCount = Int(frame.rect_float_len) / floatsPerInstance
    guard rectCount > 0, let ptr = frame.rect_ptr else { return nil }
    let bytes = Int(frame.rect_float_len) * MemoryLayout<Float>.stride
    guard let buf = ensureBuffer(&rectBuffers[slot], bytes: bytes) else { return nil }
    memcpy(buf.contents(), ptr, bytes)
    return buf
  }

  private func uploadInkBuffer(frame: CanvasFrameView, slot: Int) -> (buf: MTLBuffer, baseSegs: Int, predSegs: Int)? {
    let baseInkFloats = Int(frame.ink_float_len)
    let predFloats = predictedInkFloats.count
    let totalInkFloats = baseInkFloats + predFloats
    guard totalInkFloats / floatsPerInstance > 0 else { return nil }
    let totalBytes = totalInkFloats * MemoryLayout<Float>.stride
    guard let buf = ensureBuffer(&inkBuffers[slot], bytes: totalBytes) else { return nil }
    let baseBytes = baseInkFloats * MemoryLayout<Float>.stride
    if baseInkFloats > 0, let ptr = frame.ink_ptr {
      memcpy(buf.contents(), ptr, baseBytes)
    }
    if predFloats > 0 {
      predictedInkFloats.withUnsafeBytes { raw in
        if let src = raw.baseAddress {
          memcpy(buf.contents().advanced(by: baseBytes), src, raw.count)
        }
      }
    }
    return (buf, baseInkFloats / floatsPerInstance, predFloats / floatsPerInstance)
  }

  @discardableResult
  private func encodeDrawOps(
    cmdBuf: MTLCommandBuffer, drawableTex: MTLTexture, enc: inout MTLRenderCommandEncoder,
    uniforms: inout CameraUniforms, frame: CanvasFrameView, edrHeadroom: Float, slotIndex: Int
  ) -> Double {
    let uploadedRectBuf = uploadRectBuffer(frame: frame, slot: slotIndex)
    let uploadedInk = uploadInkBuffer(frame: frame, slot: slotIndex)
    slugPass.prepareFrame(frame: frame, slotIndex: slotIndex)
    let tImg0 = CACurrentMediaTime()
    let imageAssets =
      (frame.image_assets_epoch > 0 || frame.image_quad_float_len > 0)
      ? bridge.imageAssets(forEpoch: frame.image_assets_epoch)
      : []
    imagePass.prepareFrame(frame: frame, assets: imageAssets, slotIndex: slotIndex)
    let imgMs = (CACurrentMediaTime() - tImg0) * 1000.0

    let opCount = Int(frame.draw_op_float_len) / floatsPerDrawOp
    if opCount > 0, let opPtr = frame.draw_op_ptr {
      for opIdx in 0..<opCount {
        let base = opIdx * floatsPerDrawOp
        let kind = Int(opPtr[base].rounded())
        let start = Int(opPtr[base + 1].rounded())
        let count = Int(opPtr[base + 2].rounded())
        let opacity = opPtr[base + 3]
        guard count > 0 else { continue }

        if kind == drawOpRect, let rBuf = uploadedRectBuf {
          enc.setRenderPipelineState(pipelines.rect)
          enc.setVertexBytes(&uniforms, length: MemoryLayout<CameraUniforms>.stride, index: 0)
          enc.setFragmentBytes(&uniforms, length: MemoryLayout<CameraUniforms>.stride, index: 0)
          enc.setVertexBuffer(rBuf, offset: 0, index: 1)
          enc.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 6, instanceCount: count, baseInstance: start)
        } else if kind == drawOpInk, let iBuf = uploadedInk?.buf {
          if opacity >= 0.999 {
            enc.setRenderPipelineState(pipelines.ink)
            enc.setVertexBytes(&uniforms, length: MemoryLayout<CameraUniforms>.stride, index: 0)
            enc.setVertexBuffer(iBuf, offset: 0, index: 1)
            enc.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 6, instanceCount: count, baseInstance: start)
          } else {
            let minPt = SIMD2<Float>(opPtr[base + 4], opPtr[base + 5])
            let maxPt = SIMD2<Float>(opPtr[base + 6], opPtr[base + 7])
            encodeIsolatedInkBatch(
              cmdBuf: cmdBuf,
              drawableTex: drawableTex,
              enc: &enc,
              uniforms: &uniforms,
              inkBuf: iBuf,
              startSeg: start,
              segCount: count,
              opacity: opacity,
              minPt: minPt,
              maxPt: maxPt
            )
          }
        } else if kind == drawOpGlyph {
          withUnsafeBytes(of: uniforms) { rawUniforms in
            if let uPtr = rawUniforms.baseAddress {
              slugPass.encode(
                enc: enc,
                uniformsBytes: uPtr,
                uniformsLength: rawUniforms.count,
                startGlyph: start,
                glyphCount: count
              )
            }
          }
        } else if kind == drawOpImage {
          withUnsafeBytes(of: uniforms) { rawUniforms in
            if let uPtr = rawUniforms.baseAddress {
              imagePass.encode(
                enc: enc,
                uniformsBytes: uPtr,
                uniformsLength: rawUniforms.count,
                startQuad: start,
                quadCount: count,
                displayHeadroom: edrHeadroom
              )
            }
          }
        }
      }
    }

    if let ink = uploadedInk, ink.predSegs > 0 {
      enc.setRenderPipelineState(pipelines.ink)
      enc.setVertexBytes(&uniforms, length: MemoryLayout<CameraUniforms>.stride, index: 0)
      enc.setVertexBuffer(ink.buf, offset: 0, index: 1)
      enc.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 6, instanceCount: ink.predSegs, baseInstance: ink.baseSegs)
    }
    return imgMs
  }

  private func encodeIsolatedInkBatch(
    cmdBuf: MTLCommandBuffer,
    drawableTex: MTLTexture,
    enc: inout MTLRenderCommandEncoder,
    uniforms: inout CameraUniforms,
    inkBuf: MTLBuffer,
    startSeg: Int,
    segCount: Int,
    opacity: Float,
    minPt: SIMD2<Float>,
    maxPt: SIMD2<Float>
  ) {
    guard maxPt.x > minPt.x, maxPt.y > minPt.y else { return }
    guard let scratch = ensureScratchTexture(matching: drawableTex) else { return }

    enc.endEncoding()

    scratchPassDesc.colorAttachments[0].texture = scratch
    scratchPassDesc.colorAttachments[0].loadAction = .clear; scratchPassDesc.colorAttachments[0].storeAction = .store
    scratchPassDesc.colorAttachments[0].clearColor = MTLClearColor(red: 0, green: 0, blue: 0, alpha: 0)
    defer { scratchPassDesc.colorAttachments[0].texture = nil; resumePassDesc.colorAttachments[0].texture = nil }
    if let scratchEnc = cmdBuf.makeRenderCommandEncoder(descriptor: scratchPassDesc) {
      scratchEnc.setRenderPipelineState(pipelines.ink)
      scratchEnc.setVertexBytes(&uniforms, length: MemoryLayout<CameraUniforms>.stride, index: 0)
      scratchEnc.setVertexBuffer(inkBuf, offset: 0, index: 1)
      scratchEnc.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 6, instanceCount: segCount, baseInstance: startSeg)
      scratchEnc.endEncoding()
    }
    resumePassDesc.colorAttachments[0].texture = drawableTex
    resumePassDesc.colorAttachments[0].loadAction = .load; resumePassDesc.colorAttachments[0].storeAction = .store
    guard let resumed = cmdBuf.makeRenderCommandEncoder(descriptor: resumePassDesc) else { return }
    enc = resumed

    var comp = CompositeUniforms(minPt: minPt, maxPt: maxPt, viewport: uniforms.viewport, opacity: opacity)
    enc.setRenderPipelineState(pipelines.composite)
    enc.setVertexBytes(&comp, length: MemoryLayout<CompositeUniforms>.stride, index: 0)
    enc.setFragmentBytes(&comp, length: MemoryLayout<CompositeUniforms>.stride, index: 0)
    enc.setFragmentTexture(scratch, index: 0)
    enc.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 6)
  }

  private func ensureScratchTexture(matching target: MTLTexture) -> MTLTexture? {
    if let existing = scratchTexture,
      existing.width == target.width,
      existing.height == target.height,
      existing.pixelFormat == target.pixelFormat
    {
      return existing
    }
    let desc = MTLTextureDescriptor.texture2DDescriptor(
      pixelFormat: target.pixelFormat,
      width: target.width,
      height: target.height,
      mipmapped: false
    )
    desc.usage = [.renderTarget, .shaderRead]
    desc.storageMode = .private
    scratchTexture = device.makeTexture(descriptor: desc)
    return scratchTexture
  }

  private func encodeReticleIfVisible(enc: MTLRenderCommandEncoder, uniforms: inout CameraUniforms, frame: CanvasFrameView) {
    guard let pt = hoverPoint else { return }
    let mode = CanvasToolMode(rawValue: frame.tool_mode) ?? .select
    guard mode == .ink || mode == .eraser else { return }
    let kind: Float = mode == .ink ? 1.0 : 2.0
    let radiusPt: Float = mode == .ink ? max(frame.active_pen_width * 0.45 * Float(frame.zoom), 2.0) : max(frame.active_eraser_radius, 4.0)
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

  private func ensureBuffer(_ slot: inout MTLBuffer?, bytes: Int) -> MTLBuffer? {
    if let existing = slot, existing.length >= bytes { return existing }
    var capacity = max(4096, slot?.length ?? 4096)
    while capacity < bytes { capacity *= 2 }
    slot = device.makeBuffer(length: capacity, options: .storageModeShared)
    return slot
  }
}
