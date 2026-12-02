import MetalKit
import UIKit

/// Demand-driven 120Hz ProMotion 4x MSAA Metal renderer for the 3D sculptural Island Pods toolbar.
/// Strictly pauses (`isPaused = true`) once springs settle so idle GPU & battery cost is 0%.
@MainActor
final class Toolbar3DMetalRenderer: NSObject, MTKViewDelegate {
  private weak var mtkView: MTKView?
  private let gpu: Toolbar3DMetalResources

  private var msaaColor: MTLTexture?
  private var msaaDepth: MTLTexture?
  private var msaaWidth: Int = 0
  private var msaaHeight: Int = 0

  private let frameSemaphore = DispatchSemaphore(value: Toolbar3DMetalResources.maxInFlightFrames)
  private var frameSlot: Int = 0

  private var springs: [ToolbarIconSpring]
  private var instFloats: [Float]
  private var globFloats = [Float](repeating: 0, count: 8)
  private var metrics: [ToolbarButtonMetric] = []
  private var canvasPtSize: CGSize = CGSize(width: 1, height: 1)

  private var activeIdx: Int = 0
  private var hoverIdx: Int = -1
  private var pointerPos: CGPoint = .zero
  private var pointerNear: Bool = false
  private var isLightTheme: Bool = true
  private var reduceMotion: Bool = false
  private var isSceneActive: Bool = true
  private var lastFrameTime: CFTimeInterval = CACurrentMediaTime()

  init?(mtkView: MTKView, initialActiveIdx: Int, isLightTheme: Bool, reduceMotion: Bool) {
    guard let device = mtkView.device ?? MTLCreateSystemDefaultDevice() else { return nil }
    mtkView.device = device
    mtkView.colorPixelFormat = .bgra8Unorm
    mtkView.clearColor = MTLClearColor(red: 0, green: 0, blue: 0, alpha: 0)
    mtkView.isOpaque = false
    mtkView.backgroundColor = .clear
    mtkView.layer.isOpaque = false
    mtkView.framebufferOnly = true
    mtkView.preferredFramesPerSecond = 120
    mtkView.enableSetNeedsDisplay = false
    mtkView.isPaused = true

    guard let gpu = Toolbar3DMetalResources.create(device: device, pixelFormat: mtkView.colorPixelFormat) else {
      return nil
    }

    self.mtkView = mtkView
    self.gpu = gpu
    self.instFloats = [Float](repeating: 0, count: gpu.asset.icons.count * 24)
    self.activeIdx = max(0, min(gpu.asset.icons.count - 1, initialActiveIdx))
    self.isLightTheme = isLightTheme
    self.reduceMotion = reduceMotion

    var initialSprings = (0..<gpu.asset.icons.count).map { _ -> ToolbarIconSpring in
      var sp = ToolbarIconSpring()
      sp.snapIdleInitial()
      return sp
    }
    if initialSprings.indices.contains(self.activeIdx) {
      initialSprings[self.activeIdx].snapActiveInitial()
    }
    self.springs = initialSprings

    super.init()
    mtkView.delegate = self
  }

  func updateState(
    activeIdx: Int,
    hoverIdx: Int,
    pressedIdx: Int?,
    pointerPos: CGPoint?,
    isLightTheme: Bool,
    reduceMotion: Bool,
    isSceneActive: Bool
  ) {
    let clampedActive = max(0, min(gpu.asset.icons.count - 1, activeIdx))
    var needsWake = false

    if clampedActive != self.activeIdx {
      self.activeIdx = clampedActive
      if !reduceMotion && springs.indices.contains(clampedActive) {
        springs[clampedActive].lift.vel += 1.4
      }
      needsWake = true
    }

    if hoverIdx != self.hoverIdx {
      self.hoverIdx = hoverIdx
      needsWake = true
    }

    for i in springs.indices {
      let nextPressed = (pressedIdx == i)
      if springs[i].pressed != nextPressed {
        springs[i].pressed = nextPressed
        needsWake = true
      }
    }

    if let pos = pointerPos {
      if !self.pointerNear || abs(pos.x - self.pointerPos.x) > 0.25 || abs(pos.y - self.pointerPos.y) > 0.25 {
        self.pointerPos = pos
        self.pointerNear = true
        needsWake = true
      }
    } else if self.pointerNear {
      self.pointerNear = false
      needsWake = true
    }

    if isLightTheme != self.isLightTheme {
      self.isLightTheme = isLightTheme
      needsWake = true
    }

    if reduceMotion != self.reduceMotion {
      self.reduceMotion = reduceMotion
      needsWake = true
    }

    if isSceneActive != self.isSceneActive {
      self.isSceneActive = isSceneActive
      if !isSceneActive {
        pauseAndReleaseTransientTargets()
        return
      }
      needsWake = true
    }

    if needsWake {
      wake()
    }
  }

  func updateLayout(metrics: [ToolbarButtonMetric], canvasPtSize: CGSize) {
    let sizeChanged =
      abs(self.canvasPtSize.width - canvasPtSize.width) > 0.25
      || abs(self.canvasPtSize.height - canvasPtSize.height) > 0.25
    guard sizeChanged || self.metrics != metrics else { return }
    self.canvasPtSize = canvasPtSize
    self.metrics = metrics
    wake()
  }

  func pauseAndReleaseTransientTargets() {
    mtkView?.isPaused = true
    msaaColor = nil
    msaaDepth = nil
    msaaWidth = 0
    msaaHeight = 0
  }

  func wake() {
    guard isSceneActive, let view = mtkView, view.window != nil else { return }
    if view.isPaused {
      lastFrameTime = CACurrentMediaTime()
      view.isPaused = false
    }
  }

  func mtkView(_ view: MTKView, drawableSizeWillChange size: CGSize) {
    if size.width >= 1 && size.height >= 1 {
      wake()
    }
  }

  func draw(in view: MTKView) {
    guard
      isSceneActive,
      view.window != nil,
      !metrics.isEmpty,
      canvasPtSize.width >= 1,
      canvasPtSize.height >= 1
    else {
      view.isPaused = true
      return
    }

    // Acquire semaphore strictly BEFORE requesting currentDrawable to prevent drawable starvation.
    if frameSemaphore.wait(timeout: .now() + .milliseconds(16)) != .success {
      return
    }

    guard
      let drawable = view.currentDrawable,
      let cmdBuf = gpu.commandQueue.makeCommandBuffer()
    else {
      frameSemaphore.signal()
      return
    }

    let semaphore = frameSemaphore
    cmdBuf.addCompletedHandler { _ in
      semaphore.signal()
    }

    let pxW = drawable.texture.width
    let pxH = drawable.texture.height
    guard ensureMsaaTargets(width: pxW, height: pxH, pixelFormat: view.colorPixelFormat),
      let msaaColor,
      let msaaDepth
    else {
      cmdBuf.commit()
      return
    }

    let now = CACurrentMediaTime()
    let dt = Float(min(0.033, max(0.001, now - lastFrameTime)))
    lastFrameTime = now

    globFloats[0] = isLightTheme ? 1.0 : 0.0
    globFloats[4] = Toolbar3DConstants.shadowOpacity
    globFloats[5] = Toolbar3DConstants.shadowSoftness

    let ptr = ToolbarPointerState(
      pointerX: Float(pointerPos.x),
      pointerY: Float(pointerPos.y),
      pointerNear: pointerNear,
      activeIdx: activeIdx,
      hoverIdx: hoverIdx,
      canvasPtW: Float(canvasPtSize.width),
      canvasPtH: Float(canvasPtSize.height),
      canvasPxW: Float(pxW),
      reduceMotion: reduceMotion
    )

    var moving = false
    for (idx, icon) in gpu.asset.icons.enumerated() {
      guard idx < springs.count, idx < metrics.count, metrics[idx].quadSz > 0 else { continue }
      if Toolbar3DPhysics.stepAndPackIcon(
        index: idx,
        icon: icon,
        spring: &springs[idx],
        metric: metrics[idx],
        ptr: ptr,
        dt: dt,
        out: &instFloats
      ) {
        moving = true
      }
    }

    let slot = frameSlot
    frameSlot = (frameSlot + 1) % Toolbar3DMetalResources.maxInFlightFrames
    let instBuf = gpu.instBuffers[slot]
    let globBuf = gpu.globalsBuffers[slot]
    instFloats.withUnsafeBytes { bytes in
      if let base = bytes.baseAddress {
        memcpy(instBuf.contents(), base, bytes.count)
      }
    }
    globFloats.withUnsafeBytes { bytes in
      if let base = bytes.baseAddress {
        memcpy(globBuf.contents(), base, bytes.count)
      }
    }

    encodePass(
      cmdBuf: cmdBuf,
      msaaColor: msaaColor,
      msaaDepth: msaaDepth,
      resolveTexture: drawable.texture,
      instBuf: instBuf,
      globBuf: globBuf
    )

    cmdBuf.present(drawable)
    cmdBuf.commit()

    if !moving {
      view.isPaused = true
    }
  }

  private func encodePass(
    cmdBuf: MTLCommandBuffer,
    msaaColor: MTLTexture,
    msaaDepth: MTLTexture,
    resolveTexture: MTLTexture,
    instBuf: MTLBuffer,
    globBuf: MTLBuffer
  ) {
    let passDesc = MTLRenderPassDescriptor()
    passDesc.colorAttachments[0].texture = msaaColor
    passDesc.colorAttachments[0].resolveTexture = resolveTexture
    passDesc.colorAttachments[0].loadAction = .clear
    passDesc.colorAttachments[0].clearColor = MTLClearColor(red: 0, green: 0, blue: 0, alpha: 0)
    passDesc.colorAttachments[0].storeAction = .multisampleResolve
    passDesc.depthAttachment.texture = msaaDepth
    passDesc.depthAttachment.loadAction = .clear
    passDesc.depthAttachment.clearDepth = 1.0
    passDesc.depthAttachment.storeAction = .dontCare

    guard let enc = cmdBuf.makeRenderCommandEncoder(descriptor: passDesc) else { return }

    enc.setRenderPipelineState(gpu.shadowPipe)
    enc.setDepthStencilState(gpu.depthAlwaysNoWrite)
    enc.setVertexBuffer(instBuf, offset: 0, index: 0)
    enc.setFragmentBuffer(instBuf, offset: 0, index: 0)
    enc.setFragmentBuffer(globBuf, offset: 0, index: 1)
    enc.setFragmentTexture(gpu.shadowAtlas, index: 0)
    enc.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 6, instanceCount: gpu.asset.icons.count)

    enc.setCullMode(.none)
    enc.setVertexBuffer(gpu.meshVertBuf, offset: 0, index: 0)
    enc.setVertexBuffer(instBuf, offset: 0, index: 1)

    enc.setRenderPipelineState(gpu.meshDepthPipe)
    enc.setDepthStencilState(gpu.depthLessWrite)
    for (i, rg) in gpu.ranges.enumerated() where rg.indexCount > 0 {
      enc.drawIndexedPrimitives(
        type: .triangle,
        indexCount: rg.indexCount,
        indexType: .uint32,
        indexBuffer: gpu.meshIdxBuf,
        indexBufferOffset: rg.indexStart * MemoryLayout<UInt32>.stride,
        instanceCount: 1,
        baseVertex: 0,
        baseInstance: i
      )
    }

    enc.setRenderPipelineState(gpu.meshColorPipe)
    enc.setDepthStencilState(gpu.depthEqualNoWrite)
    enc.setFragmentBuffer(instBuf, offset: 0, index: 0)
    enc.setFragmentBuffer(globBuf, offset: 0, index: 1)
    for (i, rg) in gpu.ranges.enumerated() where rg.indexCount > 0 {
      enc.drawIndexedPrimitives(
        type: .triangle,
        indexCount: rg.indexCount,
        indexType: .uint32,
        indexBuffer: gpu.meshIdxBuf,
        indexBufferOffset: rg.indexStart * MemoryLayout<UInt32>.stride,
        instanceCount: 1,
        baseVertex: 0,
        baseInstance: i
      )
    }
    enc.endEncoding()
  }

  private func ensureMsaaTargets(width: Int, height: Int, pixelFormat: MTLPixelFormat) -> Bool {
    guard width > 0 && height > 0 else { return false }
    if msaaWidth == width && msaaHeight == height && msaaColor != nil && msaaDepth != nil {
      return true
    }
    let colorDesc = MTLTextureDescriptor.texture2DDescriptor(
      pixelFormat: pixelFormat,
      width: width,
      height: height,
      mipmapped: false
    )
    colorDesc.textureType = .type2DMultisample
    colorDesc.sampleCount = Toolbar3DMetalResources.msaaSampleCount
    colorDesc.usage = .renderTarget
    colorDesc.storageMode = .private

    let depthDesc = MTLTextureDescriptor.texture2DDescriptor(
      pixelFormat: .depth32Float,
      width: width,
      height: height,
      mipmapped: false
    )
    depthDesc.textureType = .type2DMultisample
    depthDesc.sampleCount = Toolbar3DMetalResources.msaaSampleCount
    depthDesc.usage = .renderTarget
    depthDesc.storageMode = .private

    guard
      let color = gpu.device.makeTexture(descriptor: colorDesc),
      let depth = gpu.device.makeTexture(descriptor: depthDesc)
    else {
      return false
    }
    msaaColor = color
    msaaDepth = depth
    msaaWidth = width
    msaaHeight = height
    return true
  }
}
