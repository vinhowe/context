import MetalKit

/// Shared chrome Metal pipeline cache so both the 9-icon dock and the free-floating 3D logo
/// share one `MTLDevice`, one `MTLCommandQueue`, and one set of compiled render pipelines.
@MainActor
private final class Chrome3DPipelineCache {
  struct Entry {
    let deviceId: ObjectIdentifier
    let pixelFormat: MTLPixelFormat
    let queue: MTLCommandQueue
    let library: MTLLibrary
    let shadowPipe: MTLRenderPipelineState
    let meshDepthPipe: MTLRenderPipelineState
    let meshColorPipe: MTLRenderPipelineState
    let depthAlwaysNoWrite: MTLDepthStencilState
    let depthLessWrite: MTLDepthStencilState
    let depthEqualNoWrite: MTLDepthStencilState
    let shadowSampler: MTLSamplerState
  }

  static var cached: Entry?
}

/// One-time GPU resource creation and startup bake (shadow SDF atlas + per-vertex Bezier crossings)
/// for `Toolbar3DMetalEngine` and `ContextLogo3DEngine`. Never calls `waitUntilCompleted()`; serial
/// `MTLCommandQueue` execution guarantees bake completion before the first runtime draw command buffer.
struct Toolbar3DMetalResources {
  static let maxInFlightFrames = 3
  static let msaaSampleCount = 4

  let device: MTLDevice
  let commandQueue: MTLCommandQueue
  let shadowPipe: MTLRenderPipelineState
  let meshDepthPipe: MTLRenderPipelineState
  let meshColorPipe: MTLRenderPipelineState
  let depthAlwaysNoWrite: MTLDepthStencilState
  let depthLessWrite: MTLDepthStencilState
  let depthEqualNoWrite: MTLDepthStencilState
  let shadowSampler: MTLSamplerState
  let meshVertBuf: MTLBuffer
  let meshIdxBuf: MTLBuffer
  let shadowAtlas: MTLTexture
  let instBuffers: [MTLBuffer]
  let globalsBuffers: [MTLBuffer]
  let asset: ToolbarMeshPack
  let ranges: [ToolbarIconMeshRange]

  @MainActor
  static func create(
    device: MTLDevice,
    pixelFormat: MTLPixelFormat,
    asset providedAsset: ToolbarMeshPack? = nil
  ) -> Toolbar3DMetalResources? {
    guard
      let asset = providedAsset ?? ToolbarMeshPack.loadBundled(),
      !asset.icons.isEmpty
    else {
      return nil
    }

    let shared: Chrome3DPipelineCache.Entry
    if let existing = Chrome3DPipelineCache.cached,
      existing.deviceId == ObjectIdentifier(device),
      existing.pixelFormat == pixelFormat
    {
      shared = existing
    } else {
      let sampDesc = MTLSamplerDescriptor()
      sampDesc.minFilter = .linear
      sampDesc.magFilter = .linear
      sampDesc.sAddressMode = .clampToEdge
      sampDesc.tAddressMode = .clampToEdge
      guard
        let queue = device.makeCommandQueue(),
        let library = device.makeDefaultLibrary(),
        let pipes = buildRenderPipelines(device: device, library: library, pixelFormat: pixelFormat),
        let depths = buildDepthStates(device: device),
        let shadowSampler = device.makeSamplerState(descriptor: sampDesc)
      else {
        return nil
      }
      let entry = Chrome3DPipelineCache.Entry(
        deviceId: ObjectIdentifier(device),
        pixelFormat: pixelFormat,
        queue: queue,
        library: library,
        shadowPipe: pipes.shadow,
        meshDepthPipe: pipes.depth,
        meshColorPipe: pipes.color,
        depthAlwaysNoWrite: depths.alwaysNoWrite,
        depthLessWrite: depths.lessWrite,
        depthEqualNoWrite: depths.equalNoWrite,
        shadowSampler: shadowSampler
      )
      Chrome3DPipelineCache.cached = entry
      shared = entry
    }

    guard
      !asset.vertByteRange.isEmpty,
      !asset.idxByteRange.isEmpty,
      let meshVertBuf = makeSharedBuffer(device: device, data: asset.data, range: asset.vertByteRange),
      let meshIdxBuf = makeSharedBuffer(device: device, data: asset.data, range: asset.idxByteRange),
      let shadowAtlas = makeShadowAtlasTexture(device: device)
    else {
      return nil
    }

    let instByteCount = asset.icons.count * 24 * MemoryLayout<Float>.stride
    let globByteCount = 8 * MemoryLayout<Float>.stride
    var instBufs: [MTLBuffer] = []
    var globBufs: [MTLBuffer] = []
    for _ in 0..<maxInFlightFrames {
      guard
        let ib = device.makeBuffer(length: instByteCount, options: .storageModeShared),
        let gb = device.makeBuffer(length: globByteCount, options: .storageModeShared)
      else {
        return nil
      }
      instBufs.append(ib)
      globBufs.append(gb)
    }

    guard runStartupBake(
      device: device,
      queue: shared.queue,
      library: shared.library,
      asset: asset,
      shadowAtlas: shadowAtlas,
      meshVertBuf: meshVertBuf,
      vertCount: asset.vertCount
    ) else {
      return nil
    }

    return Toolbar3DMetalResources(
      device: device,
      commandQueue: shared.queue,
      shadowPipe: shared.shadowPipe,
      meshDepthPipe: shared.meshDepthPipe,
      meshColorPipe: shared.meshColorPipe,
      depthAlwaysNoWrite: shared.depthAlwaysNoWrite,
      depthLessWrite: shared.depthLessWrite,
      depthEqualNoWrite: shared.depthEqualNoWrite,
      shadowSampler: shared.shadowSampler,
      meshVertBuf: meshVertBuf,
      meshIdxBuf: meshIdxBuf,
      shadowAtlas: shadowAtlas,
      instBuffers: instBufs,
      globalsBuffers: globBufs,
      asset: asset,
      ranges: asset.ranges
    )
  }

  private static func makeSharedBuffer(device: MTLDevice, data: Data, range: Range<Int>) -> MTLBuffer? {
    let byteCount = range.count
    guard byteCount > 0, range.lowerBound >= 0, range.upperBound <= data.count else { return nil }
    return data.withUnsafeBytes { raw in
      guard let base = raw.baseAddress else { return nil }
      return device.makeBuffer(bytes: base.advanced(by: range.lowerBound), length: byteCount, options: .storageModeShared)
    }
  }

  private static func makeShadowAtlasTexture(device: MTLDevice) -> MTLTexture? {
    let desc = MTLTextureDescriptor.texture2DDescriptor(
      pixelFormat: .r8Unorm,
      width: Toolbar3DConstants.shadowAtlasSize,
      height: Toolbar3DConstants.shadowAtlasSize,
      mipmapped: false
    )
    desc.usage = [.renderTarget, .shaderRead]
    desc.storageMode = .private
    return device.makeTexture(descriptor: desc)
  }

  private static func runStartupBake(
    device: MTLDevice,
    queue: MTLCommandQueue,
    library: MTLLibrary,
    asset: ToolbarMeshPack,
    shadowAtlas: MTLTexture,
    meshVertBuf: MTLBuffer,
    vertCount: Int
  ) -> Bool {
    guard
      let bezBuf = makeSharedBuffer(device: device, data: asset.data, range: asset.bezByteRange),
      let chBuf = makeSharedBuffer(device: device, data: asset.data, range: asset.chunkByteRange),
      let tileBuf = makeSharedBuffer(device: device, data: asset.data, range: asset.tileByteRange),
      let vsBake = library.makeFunction(name: "vs_toolbar_bake"),
      let fsBake = library.makeFunction(name: "fs_toolbar_bake_shadow"),
      let csBake = library.makeFunction(name: "cs_toolbar_bake_verts")
    else {
      return false
    }

    let shadowPipeDesc = MTLRenderPipelineDescriptor()
    shadowPipeDesc.vertexFunction = vsBake
    shadowPipeDesc.fragmentFunction = fsBake
    shadowPipeDesc.colorAttachments[0].pixelFormat = .r8Unorm

    guard
      let bakeShadowPipe = try? device.makeRenderPipelineState(descriptor: shadowPipeDesc),
      let bakeVertPipe = try? device.makeComputePipelineState(function: csBake),
      let cmdBuf = queue.makeCommandBuffer()
    else {
      return false
    }

    let passDesc = MTLRenderPassDescriptor()
    passDesc.colorAttachments[0].texture = shadowAtlas
    passDesc.colorAttachments[0].loadAction = .clear
    passDesc.colorAttachments[0].clearColor = MTLClearColor(red: 1, green: 0, blue: 0, alpha: 1)
    passDesc.colorAttachments[0].storeAction = .store
    if let enc = cmdBuf.makeRenderCommandEncoder(descriptor: passDesc) {
      enc.setRenderPipelineState(bakeShadowPipe)
      enc.setVertexBuffer(tileBuf, offset: 0, index: 2)
      enc.setFragmentBuffer(bezBuf, offset: 0, index: 0)
      enc.setFragmentBuffer(chBuf, offset: 0, index: 1)
      enc.setFragmentBuffer(tileBuf, offset: 0, index: 2)
      enc.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 6, instanceCount: asset.icons.count)
      enc.endEncoding()
    }

    if let comp = cmdBuf.makeComputeCommandEncoder() {
      var bakeParams = SIMD4<UInt32>(UInt32(vertCount), 0, 0, 0)
      comp.setComputePipelineState(bakeVertPipe)
      comp.setBuffer(bezBuf, offset: 0, index: 0)
      comp.setBuffer(chBuf, offset: 0, index: 1)
      comp.setBuffer(meshVertBuf, offset: 0, index: 2)
      comp.setBytes(&bakeParams, length: MemoryLayout<SIMD4<UInt32>>.stride, index: 3)
      let tgWidth = min(64, max(1, bakeVertPipe.maxTotalThreadsPerThreadgroup))
      comp.dispatchThreads(
        MTLSize(width: vertCount, height: 1, depth: 1),
        threadsPerThreadgroup: MTLSize(width: tgWidth, height: 1, depth: 1)
      )
      comp.endEncoding()
    }

    cmdBuf.commit()
    return true
  }

  private static func buildRenderPipelines(
    device: MTLDevice,
    library: MTLLibrary,
    pixelFormat: MTLPixelFormat
  ) -> (shadow: MTLRenderPipelineState, depth: MTLRenderPipelineState, color: MTLRenderPipelineState)? {
    guard
      let vsShadow = library.makeFunction(name: "vs_toolbar_shadow"),
      let fsShadow = library.makeFunction(name: "fs_toolbar_shadow"),
      let vsMesh = library.makeFunction(name: "vs_toolbar_mesh"),
      let fsMesh = library.makeFunction(name: "fs_toolbar_mesh")
    else {
      return nil
    }

    func applyPremulBlend(_ att: MTLRenderPipelineColorAttachmentDescriptor) {
      att.pixelFormat = pixelFormat
      att.isBlendingEnabled = true
      att.sourceRGBBlendFactor = .one
      att.destinationRGBBlendFactor = .oneMinusSourceAlpha
      att.rgbBlendOperation = .add
      att.sourceAlphaBlendFactor = .one
      att.destinationAlphaBlendFactor = .oneMinusSourceAlpha
      att.alphaBlendOperation = .add
    }

    let shDesc = MTLRenderPipelineDescriptor()
    shDesc.vertexFunction = vsShadow
    shDesc.fragmentFunction = fsShadow
    shDesc.rasterSampleCount = msaaSampleCount
    shDesc.depthAttachmentPixelFormat = .depth32Float
    applyPremulBlend(shDesc.colorAttachments[0])

    let depthDesc = MTLRenderPipelineDescriptor()
    depthDesc.vertexFunction = vsMesh
    depthDesc.fragmentFunction = nil
    depthDesc.rasterSampleCount = msaaSampleCount
    depthDesc.depthAttachmentPixelFormat = .depth32Float
    depthDesc.colorAttachments[0].pixelFormat = pixelFormat
    depthDesc.colorAttachments[0].writeMask = []

    let colorDesc = MTLRenderPipelineDescriptor()
    colorDesc.vertexFunction = vsMesh
    colorDesc.fragmentFunction = fsMesh
    colorDesc.rasterSampleCount = msaaSampleCount
    colorDesc.depthAttachmentPixelFormat = .depth32Float
    applyPremulBlend(colorDesc.colorAttachments[0])

    guard
      let shadow = try? device.makeRenderPipelineState(descriptor: shDesc),
      let depth = try? device.makeRenderPipelineState(descriptor: depthDesc),
      let color = try? device.makeRenderPipelineState(descriptor: colorDesc)
    else {
      return nil
    }
    return (shadow, depth, color)
  }

  private static func buildDepthStates(device: MTLDevice) -> (
    alwaysNoWrite: MTLDepthStencilState,
    lessWrite: MTLDepthStencilState,
    equalNoWrite: MTLDepthStencilState
  )? {
    let d1 = MTLDepthStencilDescriptor()
    d1.depthCompareFunction = .always
    d1.isDepthWriteEnabled = false

    let d2 = MTLDepthStencilDescriptor()
    d2.depthCompareFunction = .less
    d2.isDepthWriteEnabled = true

    let d3 = MTLDepthStencilDescriptor()
    d3.depthCompareFunction = .equal
    d3.isDepthWriteEnabled = false

    guard
      let s1 = device.makeDepthStencilState(descriptor: d1),
      let s2 = device.makeDepthStencilState(descriptor: d2),
      let s3 = device.makeDepthStencilState(descriptor: d3)
    else {
      return nil
    }
    return (s1, s2, s3)
  }

  /// Allocate a single-tile 4x MSAA color + depth pair, preferring `.memoryless` on Apple Silicon TBDR GPUs.
  func makeMsaaPair(sidePx: Int, storageMode: MTLStorageMode) -> (color: MTLTexture, depth: MTLTexture)? {
    let colorDesc = MTLTextureDescriptor.texture2DDescriptor(
      pixelFormat: .bgra8Unorm,
      width: sidePx,
      height: sidePx,
      mipmapped: false
    )
    colorDesc.textureType = .type2DMultisample
    colorDesc.sampleCount = Self.msaaSampleCount
    colorDesc.usage = .renderTarget
    colorDesc.storageMode = storageMode

    let depthDesc = MTLTextureDescriptor.texture2DDescriptor(
      pixelFormat: .depth32Float,
      width: sidePx,
      height: sidePx,
      mipmapped: false
    )
    depthDesc.textureType = .type2DMultisample
    depthDesc.sampleCount = Self.msaaSampleCount
    depthDesc.usage = .renderTarget
    depthDesc.storageMode = storageMode

    guard
      let color = device.makeTexture(descriptor: colorDesc),
      let depth = device.makeTexture(descriptor: depthDesc)
    else {
      return nil
    }
    return (color, depth)
  }

  /// Encode shadow + depth-prepass + depth-equal color pass for a single dirty icon into `cmdBuf`,
  /// resolving the shared `.memoryless` 4x MSAA tile directly into that button's `CAMetalLayer` drawable.
  func encodeSingleIconPass(
    cmdBuf: MTLCommandBuffer,
    iconIndex idx: Int,
    msaaColor: MTLTexture,
    msaaDepth: MTLTexture,
    resolveTexture: MTLTexture,
    instBuf: MTLBuffer,
    globBuf: MTLBuffer
  ) {
    guard idx < ranges.count else { return }
    let rg = ranges[idx]
    guard rg.indexCount > 0 else { return }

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

    enc.setRenderPipelineState(shadowPipe)
    enc.setDepthStencilState(depthAlwaysNoWrite)
    enc.setVertexBuffer(instBuf, offset: 0, index: 0)
    enc.setFragmentBuffer(instBuf, offset: 0, index: 0)
    enc.setFragmentBuffer(globBuf, offset: 0, index: 1)
    enc.setFragmentTexture(shadowAtlas, index: 0)
    enc.setFragmentSamplerState(shadowSampler, index: 0)
    enc.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 6, instanceCount: 1, baseInstance: idx)

    enc.setCullMode(.none)
    enc.setVertexBuffer(meshVertBuf, offset: 0, index: 0)
    enc.setVertexBuffer(instBuf, offset: 0, index: 1)

    enc.setRenderPipelineState(meshDepthPipe)
    enc.setDepthStencilState(depthLessWrite)
    enc.drawIndexedPrimitives(
      type: .triangle,
      indexCount: rg.indexCount,
      indexType: .uint32,
      indexBuffer: meshIdxBuf,
      indexBufferOffset: rg.indexStart * MemoryLayout<UInt32>.stride,
      instanceCount: 1,
      baseVertex: 0,
      baseInstance: idx
    )

    enc.setRenderPipelineState(meshColorPipe)
    enc.setDepthStencilState(depthEqualNoWrite)
    enc.setFragmentBuffer(instBuf, offset: 0, index: 0)
    enc.setFragmentBuffer(globBuf, offset: 0, index: 1)
    enc.drawIndexedPrimitives(
      type: .triangle,
      indexCount: rg.indexCount,
      indexType: .uint32,
      indexBuffer: meshIdxBuf,
      indexBufferOffset: rg.indexStart * MemoryLayout<UInt32>.stride,
      instanceCount: 1,
      baseVertex: 0,
      baseInstance: idx
    )

    enc.endEncoding()
  }
}
