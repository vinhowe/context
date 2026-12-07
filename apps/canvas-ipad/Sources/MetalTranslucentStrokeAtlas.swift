import Metal
import simd

/// Single pre-pass translucent ink atlas for Metal TBDR GPUs, plus rare full-screen scratch fallback.
/// Renders all visible translucent ink strokes into disjoint shelf-packed tiles before the main
/// render pass begins, then composites consecutive strokes inline inside the unbroken main pass
/// without splitting the drawable pass or triggering tile-memory `loadAction = .load` round-trips.
@MainActor
final class MetalTranslucentStrokeAtlas {
  private let device: MTLDevice
  private var pixelFormat: MTLPixelFormat
  private let maxAtlasDim: Int

  private var atlasTexture: MTLTexture?
  private var atlasDim: Int = 0
  private var tileBuffers: [MTLBuffer?] = Array(repeating: nil, count: PrefixTailRingBuffer.slotCount)
  private var compBuffers: [MTLBuffer?] = Array(repeating: nil, count: PrefixTailRingBuffer.slotCount)
  private let prePassDesc = MTLRenderPassDescriptor()
  private let scratchPassDesc = MTLRenderPassDescriptor()
  private let resumePassDesc = MTLRenderPassDescriptor()
  private var scratchTexture: MTLTexture?
  private var packed: MetalAtlasPackResult = .empty

  init(device: MTLDevice, pixelFormat: MTLPixelFormat, maxAtlasDim: Int = MetalStrokeAtlasPack.maxAtlasDim) {
    self.device = device
    self.pixelFormat = pixelFormat
    self.maxAtlasDim = maxAtlasDim
  }

  var compToTile: [Int] { packed.compToTile }

  func setTargetPixelFormat(_ format: MTLPixelFormat) {
    guard format != pixelFormat else { return }
    pixelFormat = format
    atlasTexture = nil
    atlasDim = 0
    scratchTexture = nil
  }

  func resetFrame() {
    packed = .empty
  }

  func tileIndex(for compIdx: Int) -> Int {
    MetalStrokeAtlasPack.tileIndex(for: compIdx, in: packed.compToTile)
  }

  /// Collect, shelf-pack, and upload tile/composite buffers for the current triple-buffer `slotIndex`.
  /// Performs zero allocations when the frame has no translucent ink draw ops.
  func prepare(
    frame: CanvasFrameView,
    uniforms: CameraUniforms,
    slotIndex: Int
  ) {
    let opCount = Int(frame.draw_op_float_len) / MetalStrokeAtlasPack.drawOpFloats
    guard opCount > 0, let opPtr = frame.draw_op_ptr else {
      packed = .empty
      return
    }
    let ops = MetalStrokeAtlasPack.collectTranslucentInkOps(opPtr: opPtr, opCount: opCount)
    guard !ops.isEmpty else {
      packed = .empty
      return
    }
    let viewport = MetalAtlasViewport(
      widthPt: max(1.0, uniforms.viewport.x),
      heightPt: max(1.0, uniforms.viewport.y),
      dpr: max(1.0, uniforms.dpr),
      zoom: uniforms.zoom,
      anchorOffsetRel: uniforms.anchorOffsetRel
    )
    let result = MetalStrokeAtlasPack.pack(ops, viewport: viewport, maxDim: maxAtlasDim)
    packed = result
    guard !result.tiles.isEmpty else { return }

    guard ensureAtlasTexture(minDim: result.atlasDim) != nil else {
      packed = MetalAtlasPackResult(
        atlasDim: 0,
        tiles: [],
        compToTile: [Int](repeating: MetalStrokeAtlasPack.tileOverflow, count: ops.count),
        hasOverflow: true
      )
      return
    }
    uploadTileAndCompositeBuffers(result: result, viewportPt: uniforms.viewport, slotIndex: slotIndex)
  }

  /// Encode the single atlas pre-pass into `cmdBuf` before the main drawable render pass starts.
  func encodePrePass(
    cmdBuf: MTLCommandBuffer,
    uniforms: inout CameraUniforms,
    inkBuf: MTLBuffer,
    slotIndex: Int,
    pipelines: MetalCanvasPipelines
  ) {
    let slot = ((slotIndex % PrefixTailRingBuffer.slotCount) + PrefixTailRingBuffer.slotCount) % PrefixTailRingBuffer.slotCount
    guard !packed.tiles.isEmpty,
      let atlas = atlasTexture,
      let tileBuf = tileBuffers[slot]
    else { return }

    prePassDesc.colorAttachments[0].texture = atlas
    prePassDesc.colorAttachments[0].loadAction = .clear
    prePassDesc.colorAttachments[0].storeAction = .store
    prePassDesc.colorAttachments[0].clearColor = MTLClearColor(red: 0, green: 0, blue: 0, alpha: 0)
    defer { prePassDesc.colorAttachments[0].texture = nil }

    guard let enc = cmdBuf.makeRenderCommandEncoder(descriptor: prePassDesc) else { return }
    enc.setRenderPipelineState(pipelines.inkAtlas)
    enc.setVertexBytes(&uniforms, length: MemoryLayout<CameraUniforms>.stride, index: 0)
    enc.setVertexBuffer(inkBuf, offset: 0, index: 1)
    enc.setVertexBuffer(tileBuf, offset: 0, index: 2)
    for tile in packed.tiles {
      enc.setScissorRect(
        MTLScissorRect(x: tile.atlasX, y: tile.atlasY, width: tile.tileW, height: tile.tileH)
      )
      enc.drawPrimitives(
        type: .triangle,
        vertexStart: tile.tileIdx * 6,
        vertexCount: 6,
        instanceCount: tile.segCount,
        baseInstance: tile.startSeg
      )
    }
    enc.endEncoding()
  }

  /// Composite `count` consecutive atlas tiles inline inside the unbroken main render pass.
  func encodeInlineComposite(
    enc: MTLRenderCommandEncoder,
    firstTile: Int,
    count: Int,
    slotIndex: Int,
    pipelines: MetalCanvasPipelines
  ) {
    let slot = ((slotIndex % PrefixTailRingBuffer.slotCount) + PrefixTailRingBuffer.slotCount) % PrefixTailRingBuffer.slotCount
    guard count > 0,
      let atlas = atlasTexture,
      let compBuf = compBuffers[slot]
    else { return }
    enc.setRenderPipelineState(pipelines.composite)
    enc.setVertexBuffer(compBuf, offset: 0, index: 0)
    enc.setFragmentTexture(atlas, index: 0)
    enc.setFragmentSamplerState(pipelines.compositeSampler, index: 0)
    enc.drawPrimitives(
      type: .triangle,
      vertexStart: 0,
      vertexCount: 6,
      instanceCount: count,
      baseInstance: firstTile
    )
  }

  /// Rare fallback for translucent strokes whose bounding box exceeds `maxAtlasDim`.
  func encodeOverflowFallback(
    cmdBuf: MTLCommandBuffer,
    drawableTex: MTLTexture,
    enc: inout MTLRenderCommandEncoder,
    uniforms: inout CameraUniforms,
    inkBuf: MTLBuffer,
    pipelines: MetalCanvasPipelines,
    startSeg: Int,
    segCount: Int,
    opacity: Float,
    bounds: MetalStrokeBounds
  ) {
    guard bounds.maxPt.x > bounds.minPt.x, bounds.maxPt.y > bounds.minPt.y else { return }
    guard let scratch = ensureScratchTexture(matching: drawableTex) else { return }

    enc.endEncoding()

    scratchPassDesc.colorAttachments[0].texture = scratch
    scratchPassDesc.colorAttachments[0].loadAction = .clear
    scratchPassDesc.colorAttachments[0].storeAction = .store
    scratchPassDesc.colorAttachments[0].clearColor = MTLClearColor(red: 0, green: 0, blue: 0, alpha: 0)
    defer {
      scratchPassDesc.colorAttachments[0].texture = nil
      resumePassDesc.colorAttachments[0].texture = nil
    }
    if let scratchEnc = cmdBuf.makeRenderCommandEncoder(descriptor: scratchPassDesc) {
      scratchEnc.setRenderPipelineState(pipelines.ink)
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
    resumePassDesc.colorAttachments[0].texture = drawableTex
    resumePassDesc.colorAttachments[0].loadAction = .load
    resumePassDesc.colorAttachments[0].storeAction = .store
    guard let resumed = cmdBuf.makeRenderCommandEncoder(descriptor: resumePassDesc) else { return }
    enc = resumed

    var comp = CompositeEntry(
      minPt: bounds.minPt,
      maxPt: bounds.maxPt,
      viewport: uniforms.viewport,
      opacity: opacity
    )
    enc.setRenderPipelineState(pipelines.composite)
    enc.setVertexBytes(&comp, length: MemoryLayout<CompositeEntry>.stride, index: 0)
    enc.setFragmentTexture(scratch, index: 0)
    enc.setFragmentSamplerState(pipelines.compositeSampler, index: 0)
    enc.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 6)
  }

  private func ensureAtlasTexture(minDim: Int) -> MTLTexture? {
    if let existing = atlasTexture, atlasDim >= minDim, existing.pixelFormat == pixelFormat {
      return existing
    }
    let desc = MTLTextureDescriptor.texture2DDescriptor(
      pixelFormat: pixelFormat,
      width: minDim,
      height: minDim,
      mipmapped: false
    )
    desc.usage = [.renderTarget, .shaderRead]
    desc.storageMode = .private
    guard let texture = device.makeTexture(descriptor: desc) else { return nil }
    atlasTexture = texture
    atlasDim = minDim
    return texture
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

  private func uploadTileAndCompositeBuffers(
    result: MetalAtlasPackResult,
    viewportPt: SIMD2<Float>,
    slotIndex: Int
  ) {
    let slot = ((slotIndex % PrefixTailRingBuffer.slotCount) + PrefixTailRingBuffer.slotCount) % PrefixTailRingBuffer.slotCount
    let count = result.tiles.count
    let tileBytes = count * MemoryLayout<AtlasTileUniform>.stride
    let compBytes = count * MemoryLayout<CompositeEntry>.stride
    guard let tileBuf = ensureBuffer(&tileBuffers[slot], bytes: tileBytes),
      let compBuf = ensureBuffer(&compBuffers[slot], bytes: compBytes)
    else {
      packed = MetalAtlasPackResult(
        atlasDim: 0,
        tiles: [],
        compToTile: [Int](repeating: MetalStrokeAtlasPack.tileOverflow, count: result.compToTile.count),
        hasOverflow: true
      )
      return
    }
    let invAtlas = 1.0 / Float(max(1, atlasDim))
    let tilePtr = tileBuf.contents().bindMemory(to: AtlasTileUniform.self, capacity: count)
    let compPtr = compBuf.contents().bindMemory(to: CompositeEntry.self, capacity: count)
    for tile in result.tiles {
      let spanX = max(1e-4, tile.maxPt.x - tile.minPt.x)
      let spanY = max(1e-4, tile.maxPt.y - tile.minPt.y)
      let u0 = Float(tile.atlasX) * invAtlas
      let v0 = Float(tile.atlasY) * invAtlas
      let us = Float(tile.tileW) * invAtlas
      let vs = Float(tile.tileH) * invAtlas
      tilePtr[tile.tileIdx] = AtlasTileUniform(
        minPt: tile.minPt,
        invSpanPt: SIMD2<Float>(1.0 / spanX, 1.0 / spanY),
        atlasOrigin: SIMD2<Float>(u0, v0),
        atlasScale: SIMD2<Float>(us, vs)
      )
      compPtr[tile.tileIdx] = CompositeEntry(
        minPt: tile.minPt,
        maxPt: tile.maxPt,
        uvMin: SIMD2<Float>(u0, v0),
        uvMax: SIMD2<Float>(u0 + us, v0 + vs),
        viewport: viewportPt,
        opacity: tile.opacity
      )
    }
  }

  private func ensureBuffer(_ slot: inout MTLBuffer?, bytes: Int) -> MTLBuffer? {
    if let existing = slot, existing.length >= bytes { return existing }
    var capacity = max(1024, slot?.length ?? 1024)
    while capacity < bytes { capacity *= 2 }
    slot = device.makeBuffer(length: capacity, options: .storageModeShared)
    return slot
  }
}
