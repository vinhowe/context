import MetalKit
import simd

private struct CameraUniforms {
  var origin: SIMD2<Float>
  var viewport: SIMD2<Float>
  var zoom: Float
  var dpr: Float
  var isDark: Float
  var pad: Float = 0
}

private struct ReticleUniforms {
  var posPt: SIMD2<Float>
  var radiusPt: Float
  var kind: Float
  var color: SIMD4<Float>
}

private struct CompositeUniforms {
  var minPt: SIMD2<Float>
  var maxPt: SIMD2<Float>
  var viewport: SIMD2<Float>
  var opacity: Float
  var pad: Float = 0
}

private enum BlendMode {
  case none
  case straightAlpha
  case premultipliedAlpha
}

private let floatsPerInstance = 12
private let floatsPerInkBatch = 8
private let idlePauseDelaySec: CFTimeInterval = 0.22

/// Demand-driven 120Hz Metal renderer consuming Rust's aligned GPU buffers directly.
/// Uses z-ordered offscreen transparency-layer isolation for translucent/dimmed strokes so
/// overlapping SDF capsules never double-blend at joints while keeping 0 overhead for opaque frames.
@MainActor
final class MetalCanvasRenderer: NSObject, MTKViewDelegate {
  private let bridge: CanvasEngineBridge
  private weak var mtkView: MTKView?
  private let device: MTLDevice
  private let commandQueue: MTLCommandQueue
  private let gridPipeline: MTLRenderPipelineState
  private let rectPipeline: MTLRenderPipelineState
  private let inkPipeline: MTLRenderPipelineState
  private let reticlePipeline: MTLRenderPipelineState
  private let compositePipeline: MTLRenderPipelineState

  private var rectBuffer: MTLBuffer?
  private var inkBuffer: MTLBuffer?
  private var scratchTexture: MTLTexture?
  var predictedInkFloats: [Float] = []
  var hoverPoint: CGPoint?
  var isActivelyInteracting = false

  private var lastActivityTime: CFTimeInterval = CACurrentMediaTime()
  private var fpsWindowStart: CFTimeInterval = 0
  private var fpsFrameCount: Int = 0
  private var prepAccumMs: Double = 0

  init?(mtkView: MTKView, bridge: CanvasEngineBridge) {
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
    self.commandQueue = queue

    let pixelFormat = mtkView.colorPixelFormat
    do {
      gridPipeline = try Self.makePipeline(
        device: device, library: library, vs: "grid_vs", fs: "grid_fs",
        format: pixelFormat, blend: .none
      )
      rectPipeline = try Self.makePipeline(
        device: device, library: library, vs: "rect_vs", fs: "rect_fs",
        format: pixelFormat, blend: .straightAlpha
      )
      inkPipeline = try Self.makePipeline(
        device: device, library: library, vs: "ink_vs", fs: "ink_fs",
        format: pixelFormat, blend: .straightAlpha
      )
      reticlePipeline = try Self.makePipeline(
        device: device, library: library, vs: "reticle_vs", fs: "reticle_fs",
        format: pixelFormat, blend: .straightAlpha
      )
      compositePipeline = try Self.makePipeline(
        device: device, library: library, vs: "composite_vs", fs: "composite_fs",
        format: pixelFormat, blend: .premultipliedAlpha
      )
    } catch {
      return nil
    }
    super.init()
  }

  /// Wake the 120Hz display loop immediately on any touch, hover, gesture, or UI command.
  func markActive() {
    lastActivityTime = CACurrentMediaTime()
    if let view = mtkView, view.isPaused {
      view.isPaused = false
      bridge.resetPresenceStepClock()
      fpsWindowStart = 0
      fpsFrameCount = 0
      prepAccumMs = 0
      if bridge.isIdle {
        bridge.isIdle = false
      }
    }
  }

  func mtkView(_ view: MTKView, drawableSizeWillChange size: CGSize) {
    markActive()
  }

  func draw(in view: MTKView) {
    let bounds = view.bounds
    guard bounds.width > 0, bounds.height > 0 else { return }

    let t0 = CACurrentMediaTime()
    let frame = bridge.prepareFrame(viewportW: bounds.width, viewportH: bounds.height)
    let prepMs = (CACurrentMediaTime() - t0) * 1000.0
    recordFrameMetrics(now: t0, prepMs: prepMs)

    guard
      let descriptor = view.currentRenderPassDescriptor,
      let drawable = view.currentDrawable,
      let cmdBuf = commandQueue.makeCommandBuffer(),
      var enc = cmdBuf.makeRenderCommandEncoder(descriptor: descriptor)
    else {
      return
    }

    let isDark = view.traitCollection.userInterfaceStyle == .dark
    var uniforms = CameraUniforms(
      origin: SIMD2<Float>(Float(frame.origin_x), Float(frame.origin_y)),
      viewport: SIMD2<Float>(Float(bounds.width), Float(bounds.height)),
      zoom: Float(frame.zoom),
      dpr: Float(view.contentScaleFactor),
      isDark: isDark ? 1.0 : 0.0
    )

    enc.setRenderPipelineState(gridPipeline)
    enc.setVertexBytes(&uniforms, length: MemoryLayout<CameraUniforms>.stride, index: 0)
    enc.setFragmentBytes(&uniforms, length: MemoryLayout<CameraUniforms>.stride, index: 0)
    enc.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)

    encodeRects(enc: enc, uniforms: &uniforms, frame: frame)
    encodeInkBatches(
      cmdBuf: cmdBuf,
      drawableTex: drawable.texture,
      enc: &enc,
      uniforms: &uniforms,
      frame: frame
    )
    encodeReticleIfVisible(enc: enc, uniforms: &uniforms, frame: frame)

    enc.endEncoding()
    cmdBuf.present(drawable)
    cmdBuf.commit()

    if !isActivelyInteracting && (t0 - lastActivityTime) >= idlePauseDelaySec {
      view.isPaused = true
      #if DEBUG
        if !bridge.isIdle { bridge.isIdle = true }
        if bridge.fps != 0 { bridge.fps = 0 }
      #endif
    }
  }

  private func encodeRects(
    enc: MTLRenderCommandEncoder,
    uniforms: inout CameraUniforms,
    frame: CanvasFrameView
  ) {
    let rectCount = Int(frame.rect_float_len) / floatsPerInstance
    guard rectCount > 0, let ptr = frame.rect_ptr else { return }
    let bytes = Int(frame.rect_float_len) * MemoryLayout<Float>.stride
    guard let buf = ensureBuffer(&rectBuffer, bytes: bytes) else { return }
    memcpy(buf.contents(), ptr, bytes)
    enc.setRenderPipelineState(rectPipeline)
    enc.setVertexBytes(&uniforms, length: MemoryLayout<CameraUniforms>.stride, index: 0)
    enc.setVertexBuffer(buf, offset: 0, index: 1)
    enc.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 6, instanceCount: rectCount)
  }

  private func encodeInkBatches(
    cmdBuf: MTLCommandBuffer,
    drawableTex: MTLTexture,
    enc: inout MTLRenderCommandEncoder,
    uniforms: inout CameraUniforms,
    frame: CanvasFrameView
  ) {
    let baseInkFloats = Int(frame.ink_float_len)
    let predFloats = predictedInkFloats.count
    let totalInkFloats = baseInkFloats + predFloats
    let totalInkSegs = totalInkFloats / floatsPerInstance
    guard totalInkSegs > 0 else { return }

    let totalBytes = totalInkFloats * MemoryLayout<Float>.stride
    guard let buf = ensureBuffer(&inkBuffer, bytes: totalBytes) else { return }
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

    let batchCount = Int(frame.ink_batch_float_len) / floatsPerInkBatch
    if batchCount > 0, let bPtr = frame.ink_batch_ptr {
      for b in 0..<batchCount {
        let base = b * floatsPerInkBatch
        let startSeg = Int(bPtr[base])
        let segCount = Int(bPtr[base + 1])
        let opacity = bPtr[base + 2]
        guard segCount > 0 else { continue }

        if opacity >= 0.999 {
          enc.setRenderPipelineState(inkPipeline)
          enc.setVertexBytes(&uniforms, length: MemoryLayout<CameraUniforms>.stride, index: 0)
          enc.setVertexBuffer(buf, offset: 0, index: 1)
          enc.drawPrimitives(
            type: .triangle,
            vertexStart: 0,
            vertexCount: 6,
            instanceCount: segCount,
            baseInstance: startSeg
          )
        } else {
          let minPt = SIMD2<Float>(bPtr[base + 3], bPtr[base + 4])
          let maxPt = SIMD2<Float>(bPtr[base + 5], bPtr[base + 6])
          encodeIsolatedInkBatch(
            cmdBuf: cmdBuf,
            drawableTex: drawableTex,
            enc: &enc,
            uniforms: &uniforms,
            inkBuf: buf,
            startSeg: startSeg,
            segCount: segCount,
            opacity: opacity,
            minPt: minPt,
            maxPt: maxPt
          )
        }
      }
    }

    let predSegs = predFloats / floatsPerInstance
    if predSegs > 0 {
      let baseSegs = baseInkFloats / floatsPerInstance
      enc.setRenderPipelineState(inkPipeline)
      enc.setVertexBytes(&uniforms, length: MemoryLayout<CameraUniforms>.stride, index: 0)
      enc.setVertexBuffer(buf, offset: 0, index: 1)
      enc.drawPrimitives(
        type: .triangle,
        vertexStart: 0,
        vertexCount: 6,
        instanceCount: predSegs,
        baseInstance: baseSegs
      )
    }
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

    let scratchDesc = MTLRenderPassDescriptor()
    scratchDesc.colorAttachments[0].texture = scratch
    scratchDesc.colorAttachments[0].loadAction = .clear
    scratchDesc.colorAttachments[0].clearColor = MTLClearColor(red: 0, green: 0, blue: 0, alpha: 0)
    scratchDesc.colorAttachments[0].storeAction = .store

    if let scratchEnc = cmdBuf.makeRenderCommandEncoder(descriptor: scratchDesc) {
      scratchEnc.setRenderPipelineState(inkPipeline)
      scratchEnc.setVertexBytes(&uniforms, length: MemoryLayout<CameraUniforms>.stride, index: 0)
      scratchEnc.setVertexBuffer(inkBuf, offset: 0, index: 1)
      scratchEnc.drawPrimitives(
        type: .triangle,
        vertexStart: 0,
        vertexCount: 6,
        instanceCount: segCount,
        baseInstance: startSeg
      )
      scratchEnc.endEncoding()
    }

    let resumeDesc = MTLRenderPassDescriptor()
    resumeDesc.colorAttachments[0].texture = drawableTex
    resumeDesc.colorAttachments[0].loadAction = .load
    resumeDesc.colorAttachments[0].storeAction = .store
    guard let resumed = cmdBuf.makeRenderCommandEncoder(descriptor: resumeDesc) else { return }
    enc = resumed

    var comp = CompositeUniforms(
      minPt: minPt,
      maxPt: maxPt,
      viewport: uniforms.viewport,
      opacity: opacity
    )
    enc.setRenderPipelineState(compositePipeline)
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

  private func encodeReticleIfVisible(
    enc: MTLRenderCommandEncoder,
    uniforms: inout CameraUniforms,
    frame: CanvasFrameView
  ) {
    guard let pt = hoverPoint else { return }
    let mode = CanvasToolMode(rawValue: frame.tool_mode) ?? .select
    guard mode == .ink || mode == .eraser else { return }

    let kind: Float = mode == .ink ? 1.0 : 2.0
    let radiusPt: Float =
      mode == .ink
      ? max(frame.active_pen_width * 0.45 * Float(frame.zoom), 2.0)
      : max(frame.active_eraser_radius, 4.0)
    var reticle = ReticleUniforms(
      posPt: SIMD2<Float>(Float(pt.x), Float(pt.y)),
      radiusPt: radiusPt,
      kind: kind,
      color: SIMD4<Float>(
        frame.active_color_r,
        frame.active_color_g,
        frame.active_color_b,
        frame.active_color_a
      )
    )
    enc.setRenderPipelineState(reticlePipeline)
    enc.setVertexBytes(&uniforms, length: MemoryLayout<CameraUniforms>.stride, index: 0)
    enc.setVertexBytes(&reticle, length: MemoryLayout<ReticleUniforms>.stride, index: 1)
    enc.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 6)
  }

  private func recordFrameMetrics(now: CFTimeInterval, prepMs: Double) {
    #if DEBUG
      if fpsWindowStart == 0 {
        fpsWindowStart = now
      }
      fpsFrameCount += 1
      prepAccumMs += prepMs
      let elapsed = now - fpsWindowStart
      if elapsed >= 0.45 {
        let nextFps = Int((Double(fpsFrameCount) / elapsed).rounded())
        let avgPrep = prepAccumMs / Double(max(fpsFrameCount, 1))
        if bridge.fps != nextFps { bridge.fps = nextFps }
        bridge.rustPrepMs = avgPrep
        fpsWindowStart = now
        fpsFrameCount = 0
        prepAccumMs = 0
      }
    #endif
  }

  private func ensureBuffer(_ slot: inout MTLBuffer?, bytes: Int) -> MTLBuffer? {
    if let existing = slot, existing.length >= bytes {
      return existing
    }
    var capacity = max(4096, slot?.length ?? 4096)
    while capacity < bytes { capacity *= 2 }
    slot = device.makeBuffer(length: capacity, options: .storageModeShared)
    return slot
  }

  private static func makePipeline(
    device: MTLDevice,
    library: MTLLibrary,
    vs: String,
    fs: String,
    format: MTLPixelFormat,
    blend: BlendMode
  ) throws -> MTLRenderPipelineState {
    let desc = MTLRenderPipelineDescriptor()
    desc.vertexFunction = library.makeFunction(name: vs)
    desc.fragmentFunction = library.makeFunction(name: fs)
    let att = desc.colorAttachments[0]
    att?.pixelFormat = format
    switch blend {
    case .none:
      break
    case .straightAlpha:
      att?.isBlendingEnabled = true
      att?.rgbBlendOperation = .add
      att?.alphaBlendOperation = .add
      att?.sourceRGBBlendFactor = .sourceAlpha
      att?.destinationRGBBlendFactor = .oneMinusSourceAlpha
      att?.sourceAlphaBlendFactor = .one
      att?.destinationAlphaBlendFactor = .oneMinusSourceAlpha
    case .premultipliedAlpha:
      att?.isBlendingEnabled = true
      att?.rgbBlendOperation = .add
      att?.alphaBlendOperation = .add
      att?.sourceRGBBlendFactor = .one
      att?.destinationRGBBlendFactor = .oneMinusSourceAlpha
      att?.sourceAlphaBlendFactor = .one
      att?.destinationAlphaBlendFactor = .oneMinusSourceAlpha
    }
    return try device.makeRenderPipelineState(descriptor: desc)
  }
}
