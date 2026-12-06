import CoreGraphics
import Foundation
import MetalKit
import UIKit

struct MetalSendableBox<T>: @unchecked Sendable {
  let value: T
}

/// `@MainActor` Metal textured-quad pass (`DRAW_OP_IMAGE = 3`) orchestrating pipeline/quad buffers
/// and delegating asset residency to `MetalImageTextureCache`, `MetalPdfSnapshotCache`, and `MetalLiveWidgetTileStore`.
@MainActor
final class MetalImagePass {
  static let floatsPerQuad = 16
  static let stateMask: UInt32 = 0x3
  static let stateTexture: UInt32 = 0
  static let stateLoading: UInt32 = 1
  static let stateMissing: UInt32 = 2
  static let stateCorrupt: UInt32 = 3
  private static let maxInFlightSlots = 3

  private struct ImageEdrUniforms {
    var sourceHeadroom: Float
    var displayHeadroom: Float
    var texIsLinear: Float
    var pad: Float = 0
  }

  private let device: MTLDevice
  private let library: MTLLibrary
  private let uploadQueue: MTLCommandQueue?
  private var pixelFormat: MTLPixelFormat
  private var isLinearTarget: Bool
  private var pipeline: MTLRenderPipelineState
  private let sampler: MTLSamplerState
  private let fallbackTexture: MTLTexture
  private let onNeedsRedraw: @MainActor () -> Void
  private let onAssetStatusChange: (@MainActor (_ sha256: String, _ pageIndex: UInt32?, _ status: String) -> Void)?

  private var imageCache: MetalImageTextureCache!
  private var pdfSnapshotCache: MetalPdfSnapshotCache!
  private let liveWidgetTiles = MetalLiveWidgetTileStore()
  private let textureViews = MetalTextureViewBridge()
  private var quadBuffers: [MTLBuffer?] = [nil, nil, nil]
  private var activeQuadSlot: Int = 0
  var resolvedTextures: [MTLTexture] = []
  var resolvedUvRects: [LiveWidgetUvRect?] = []
  private(set) var hasVisibleHdr: Bool = false
  private var textureHeadrooms: [ObjectIdentifier: Float] = [:]
  private var lastReportedStatuses: [String: String] = [:]
  private var visibleImagesScratch = Set<String>()
  private var resolvedByIdScratch: [UInt32: (UInt32, MTLTexture?, LiveWidgetUvRect?)] = [:]
  nonisolated(unsafe) private var memoryWarningObserver: NSObjectProtocol?

  deinit {
    if let obs = memoryWarningObserver {
      NotificationCenter.default.removeObserver(obs)
    }
  }

  init?(
    device: MTLDevice,
    library: MTLLibrary,
    pixelFormat: MTLPixelFormat,
    blobCache: BlobCache = .shared,
    pdfRasterizer: PdfRasterizer = .shared,
    upgradeDebounceNs: UInt64 = PhotoLodPolicy.upgradeDebounceNs,
    onNeedsRedraw: @escaping @MainActor () -> Void,
    onAssetStatusChange: (@MainActor (_ sha256: String, _ pageIndex: UInt32?, _ status: String) -> Void)? = nil
  ) {
    guard let pipelineState = Self.makeImagePipeline(device: device, library: library, pixelFormat: pixelFormat) else { return nil }

    let samplerDesc = MTLSamplerDescriptor()
    samplerDesc.minFilter = .linear; samplerDesc.magFilter = .linear; samplerDesc.mipFilter = .linear
    samplerDesc.sAddressMode = .clampToEdge; samplerDesc.tAddressMode = .clampToEdge
    guard let samplerState = device.makeSamplerState(descriptor: samplerDesc) else { return nil }

    let fbDesc = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .bgra8Unorm, width: 1, height: 1, mipmapped: false)
    fbDesc.storageMode = .shared; fbDesc.usage = [.shaderRead, .pixelFormatView]
    guard let fbTex = device.makeTexture(descriptor: fbDesc) else { return nil }
    let zeroPixel: [UInt8] = [0, 0, 0, 0]
    fbTex.replace(region: MTLRegionMake2D(0, 0, 1, 1), mipmapLevel: 0, withBytes: zeroPixel, bytesPerRow: 4)

    self.device = device
    self.library = library
    let queue = device.makeCommandQueue()
    let linear = pixelFormat == .rgba16Float || pixelFormat == .rgba32Float
    self.uploadQueue = queue
    self.pixelFormat = pixelFormat
    self.isLinearTarget = linear
    self.pipeline = pipelineState
    self.sampler = samplerState
    self.fallbackTexture = fbTex
    self.onNeedsRedraw = onNeedsRedraw
    self.onAssetStatusChange = onAssetStatusChange

    self.imageCache = MetalImageTextureCache(
      device: device,
      uploadQueue: queue,
      isLinearTarget: linear,
      blobCache: blobCache,
      upgradeDebounceNs: upgradeDebounceNs,
      onNeedsRedraw: onNeedsRedraw,
      onReportStatus: { [weak self] sha, status in
        self?.reportStatus(sha256: sha, pageIndex: nil, status: status)
      },
      onSetHeadroom: { [weak self] tex, headroom in
        self?.textureHeadrooms[ObjectIdentifier(tex)] = headroom
      },
      onRemoveHeadroom: { [weak self] tex in self?.evictTextureMeta(tex) }
    )

    self.pdfSnapshotCache = MetalPdfSnapshotCache(
      device: device,
      uploadQueue: queue,
      isLinearTarget: linear,
      blobCache: blobCache,
      pdfRasterizer: pdfRasterizer,
      onNeedsRedraw: onNeedsRedraw,
      onReportStatus: { [weak self] sha, pageIndex, status in
        self?.reportStatus(sha256: sha, pageIndex: pageIndex, status: status)
      },
      onSetHeadroom: { [weak self] tex, headroom in
        self?.textureHeadrooms[ObjectIdentifier(tex)] = headroom
      },
      onRemoveHeadroom: { [weak self] tex in self?.evictTextureMeta(tex) }
    )

    self.memoryWarningObserver = NotificationCenter.default.addObserver(
      forName: UIApplication.didReceiveMemoryWarningNotification,
      object: nil,
      queue: .main
    ) { [weak self] _ in
      Task { @MainActor [weak self] in
        self?.handleMemoryWarning()
      }
    }
  }

  static func resolveQuadState(rawFlags: UInt32, texId: UInt32, resolvedState: UInt32?) -> UInt32 {
    if let resolvedState {
      return resolvedState
    }
    if texId == 0 && (rawFlags & stateMask) == stateCorrupt {
      return stateCorrupt
    }
    return stateMissing
  }

  func setSnapshotDataUrlFetcher(_ fetcher: (@MainActor (_ textureId: UInt32) -> String?)?) { pdfSnapshotCache.onFetchSnapshotDataUrl = fetcher }
  static func isSafeSnapshotDataUrl(_ url: String) -> Bool { WidgetSnapshotUrlSafety.isSafeSnapshotDataUrl(url) }

  func uploadLiveWidgetTile(nodeId: String, cgImage: CGImage, uvRect: LiveWidgetUvRect) {
    liveWidgetTiles.upload(
      nodeId: nodeId,
      cgImage: cgImage,
      uvRect: uvRect,
      device: device,
      uploadQueue: uploadQueue,
      isLinearTarget: isLinearTarget
    ) { [weak self] tex, headroom, prevTex in
      guard let self else { return }
      if let prevTex, ObjectIdentifier(prevTex) != ObjectIdentifier(tex) { self.evictTextureMeta(prevTex) }
      self.textureHeadrooms[ObjectIdentifier(tex)] = headroom
      self.onNeedsRedraw()
    }
  }

  func retainLiveWidgetTiles(_ activeIds: Set<String>) {
    let evicted = liveWidgetTiles.retainOnly(activeIds)
    for tex in evicted { evictTextureMeta(tex) }
    if !evicted.isEmpty { onNeedsRedraw() }
  }

  func setTargetPixelFormat(_ format: MTLPixelFormat) {
    guard format != pixelFormat,
      let next = Self.makeImagePipeline(device: device, library: library, pixelFormat: format)
    else { return }
    pixelFormat = format
    isLinearTarget = format == .rgba16Float || format == .rgba32Float
    pipeline = next
  }

  private static func makeImagePipeline(
    device: MTLDevice, library: MTLLibrary, pixelFormat: MTLPixelFormat
  ) -> MTLRenderPipelineState? {
    guard let vs = library.makeFunction(name: "image_vs"), let fs = library.makeFunction(name: "image_fs") else { return nil }
    let desc = MTLRenderPipelineDescriptor()
    desc.vertexFunction = vs; desc.fragmentFunction = fs
    let att = desc.colorAttachments[0]
    att?.pixelFormat = pixelFormat; att?.isBlendingEnabled = true
    att?.rgbBlendOperation = .add; att?.alphaBlendOperation = .add
    att?.sourceRGBBlendFactor = .one; att?.destinationRGBBlendFactor = .oneMinusSourceAlpha
    att?.sourceAlphaBlendFactor = .one; att?.destinationAlphaBlendFactor = .oneMinusSourceAlpha
    return try? device.makeRenderPipelineState(descriptor: desc)
  }

  private func evictTextureMeta(_ tex: MTLTexture) {
    textureHeadrooms.removeValue(forKey: ObjectIdentifier(tex))
    textureViews.remove(for: tex)
    TextureLumaCache.shared.remove(for: tex)
  }

  func debugStoreLiveWidgetTile(nodeId: String, texture: MTLTexture, uvRect: LiveWidgetUvRect) {
    liveWidgetTiles.storeDirectForTesting(nodeId: nodeId, texture: texture, uvRect: uvRect)
  }

  func debugPreparedQuadUvs(at index: Int) -> (Float, Float, Float, Float)? {
    guard index >= 0, index < resolvedTextures.count, let buf = quadBuffers[activeQuadSlot] else { return nil }
    let raw = buf.contents()
    let base = index * Self.floatsPerQuad
    let stride = MemoryLayout<Float>.stride
    return (
      raw.load(fromByteOffset: (base + 4) * stride, as: Float.self),
      raw.load(fromByteOffset: (base + 5) * stride, as: Float.self),
      raw.load(fromByteOffset: (base + 6) * stride, as: Float.self),
      raw.load(fromByteOffset: (base + 7) * stride, as: Float.self)
    )
  }

  func prepareFrame(frame: CanvasFrameView, assets: [CanvasImageAssetDescriptor], slotIndex: Int = 0) {
    let slot = ((slotIndex % Self.maxInFlightSlots) + Self.maxInFlightSlots) % Self.maxInFlightSlots
    activeQuadSlot = slot
    visibleImagesScratch.removeAll(keepingCapacity: true)
    resolvedByIdScratch.removeAll(keepingCapacity: true)
    for item in assets {
      if item.kind == .media_image, let sha = item.sha256, !sha.isEmpty { visibleImagesScratch.insert(sha.lowercased()) }
      resolvedByIdScratch[item.texture_id] = resolveAsset(item, epoch: frame.image_assets_epoch)
    }
    imageCache.beginFrame(visibleImageShas: visibleImagesScratch)

    let quadCount = Int(frame.image_quad_float_len) / Self.floatsPerQuad
    guard quadCount > 0, let srcPtr = frame.image_quad_ptr else {
      resolvedTextures.removeAll(keepingCapacity: true)
      resolvedUvRects.removeAll(keepingCapacity: true)
      hasVisibleHdr = false
      return
    }

    let totalBytes = Int(frame.image_quad_float_len) * MemoryLayout<Float>.stride
    guard let buf = ensureQuadBuffer(bytes: totalBytes, slot: slot) else {
      resolvedTextures.removeAll(keepingCapacity: true)
      resolvedUvRects.removeAll(keepingCapacity: true)
      hasVisibleHdr = false
      return
    }
    memcpy(buf.contents(), srcPtr, totalBytes)

    resolvedTextures.removeAll(keepingCapacity: true)
    resolvedTextures.reserveCapacity(quadCount)
    resolvedUvRects.removeAll(keepingCapacity: true)
    resolvedUvRects.reserveCapacity(quadCount)
    var sawHdr = false

    let rawContents = buf.contents()
    for idx in 0..<quadCount {
      let flagsOffset = (idx * Self.floatsPerQuad + 10) * MemoryLayout<UInt32>.stride
      let texIdOffset = (idx * Self.floatsPerQuad + 11) * MemoryLayout<UInt32>.stride
      let rawFlags = rawContents.load(fromByteOffset: flagsOffset, as: UInt32.self)
      let texId = rawContents.load(fromByteOffset: texIdOffset, as: UInt32.self) & 0x007f_ffff

      let resolved = resolvedByIdScratch[texId]
      let state = Self.resolveQuadState(rawFlags: rawFlags, texId: texId, resolvedState: resolved?.0)
      let effectiveFlags = (rawFlags & ~Self.stateMask) | (state & Self.stateMask)
      rawContents.storeBytes(of: effectiveFlags, toByteOffset: flagsOffset, as: UInt32.self)
      let sliceUv = state == Self.stateTexture ? resolved?.2 : nil
      if let uvRect = sliceUv, !uvRect.isFull {
        MetalLiveWidgetTileStore.writeRemappedUvs(
          to: rawContents, quadIndex: idx, floatsPerQuad: Self.floatsPerQuad, uvRect: uvRect
        )
      }
      let tex = state == Self.stateTexture ? resolved?.1 : nil
      if let tex, tex.pixelFormat == .rgba16Float || (textureHeadrooms[ObjectIdentifier(tex)] ?? 1.0) > 1.03 {
        sawHdr = true
      }
      resolvedTextures.append(tex ?? fallbackTexture)
      resolvedUvRects.append(sliceUv)
    }
    hasVisibleHdr = sawHdr
  }

  func debugPreparedQuadFlags() -> [UInt32] {
    guard !resolvedTextures.isEmpty, let buf = quadBuffers[activeQuadSlot] else { return [] }
    let rawContents = buf.contents()
    var out: [UInt32] = []
    out.reserveCapacity(resolvedTextures.count)
    for idx in 0..<resolvedTextures.count {
      let flagsOffset = (idx * Self.floatsPerQuad + 10) * MemoryLayout<UInt32>.stride
      out.append(rawContents.load(fromByteOffset: flagsOffset, as: UInt32.self))
    }
    return out
  }

  func debugHasImageTexture(sha256: String) -> Bool {
    imageCache.debugHasTexture(sha256: sha256)
  }

  func debugImageLodBucket(sha256: String) -> Int? {
    imageCache.debugTextureLodBucket(sha256: sha256)
  }

  func debugImagePixelSize(sha256: String) -> (Int, Int)? {
    imageCache.debugTexturePixelSize(sha256: sha256)
  }

  func debugHasPdfTexture(sha256: String, pageIndex: UInt32) -> Bool {
    pdfSnapshotCache.debugHasPdfTexture(sha256: sha256, pageIndex: pageIndex)
  }

  func prepareRawQuadsForTesting(quads: [Float], assets: [CanvasImageAssetDescriptor]) {
    quads.withUnsafeBufferPointer { ptr in
      let view = CanvasFrameView(
        origin_x: 0,
        origin_y: 0,
        zoom: 1,
        rect_ptr: nil,
        rect_float_len: 0,
        ink_ptr: nil,
        ink_float_len: 0,
        draw_op_ptr: nil,
        draw_op_float_len: 0,
        node_count: 0,
        tool_mode: 0,
        eraser_mode: 0,
        active_pen_width: 4,
        active_eraser_radius: 16,
        active_color_r: 0,
        active_color_g: 0,
        active_color_b: 0,
        active_color_a: 1,
        can_undo: false,
        can_redo: false,
        glyph_ptr: nil,
        glyph_float_len: 0,
        slug_curve_ptr: nil,
        slug_curve_float_len: 0,
        slug_band_ptr: nil,
        slug_band_u32_len: 0,
        slug_epoch: 0,
        image_quad_ptr: ptr.baseAddress,
        image_quad_float_len: quads.count,
        image_assets_epoch: assets.isEmpty ? 0 : 1,
        anchor_offset_rel_x: 0,
        anchor_offset_rel_y: 0,
        static_epoch: 0,
        static_rect_float_len: 0,
        static_ink_float_len: 0,
        static_glyph_float_len: 0,
        static_image_quad_float_len: 0
      )
      prepareFrame(frame: view, assets: assets)
    }
  }

  func sourceHeadroom(for texture: MTLTexture) -> Float {
    textureHeadrooms[ObjectIdentifier(texture)] ?? 1.0
  }

  func encode(
    enc: MTLRenderCommandEncoder,
    uniformsBytes: UnsafeRawPointer,
    uniformsLength: Int,
    startQuad: Int,
    quadCount: Int,
    displayHeadroom: Float = 1.0
  ) {
    guard quadCount > 0,
      startQuad >= 0,
      startQuad + quadCount <= resolvedTextures.count,
      let buf = quadBuffers[activeQuadSlot]
    else {
      return
    }

    enc.setRenderPipelineState(pipeline)
    enc.setVertexBytes(uniformsBytes, length: uniformsLength, index: 0)
    enc.setFragmentBytes(uniformsBytes, length: uniformsLength, index: 0)
    enc.setVertexBuffer(buf, offset: 0, index: 1)
    enc.setFragmentSamplerState(sampler, index: 0)

    let safeDisplayHeadroom = max(1.0, displayHeadroom)
    let endQuad = startQuad + quadCount
    var runStart = startQuad
    var runTex = resolvedTextures[startQuad]
    var runTexId = ObjectIdentifier(runTex)

    func flushRun(end: Int) {
      let samplingTex = textureViews.resolveSamplingTexture(runTex, isLinearTarget: isLinearTarget)
      let texIsLinear: Float = (samplingTex.pixelFormat == .rgba16Float || samplingTex.pixelFormat == .rgba32Float) ? 1.0 : 0.0
      var edr = ImageEdrUniforms(
        sourceHeadroom: textureHeadrooms[runTexId] ?? 1.0,
        displayHeadroom: safeDisplayHeadroom,
        texIsLinear: texIsLinear
      )
      enc.setFragmentBytes(&edr, length: MemoryLayout<ImageEdrUniforms>.stride, index: 1)
      enc.setFragmentTexture(samplingTex, index: 0)
      enc.drawPrimitives(
        type: .triangle, vertexStart: 0, vertexCount: 6, instanceCount: end - runStart, baseInstance: runStart
      )
    }

    for idx in (startQuad + 1)..<endQuad {
      let tex = resolvedTextures[idx]
      let tid = ObjectIdentifier(tex)
      if tid != runTexId {
        flushRun(end: idx)
        runStart = idx
        runTex = tex
        runTexId = tid
      }
    }

    flushRun(end: endQuad)
  }

  func makeTexture(from cgImage: CGImage) -> MTLTexture? {
    guard let (tex, headroom) = MetalTextureUploader.buildTextureOffMainThread(
      from: cgImage,
      device: device,
      uploadQueue: uploadQueue,
      isLinearTarget: isLinearTarget
    ) else {
      return nil
    }
    textureHeadrooms[ObjectIdentifier(tex)] = headroom
    return tex
  }

  func handleMemoryWarning() {
    imageCache.handleMemoryWarning()
    pdfSnapshotCache.handleMemoryWarning()
    for tex in liveWidgetTiles.clear() {
      textureHeadrooms.removeValue(forKey: ObjectIdentifier(tex))
    }
  }

  func dispose() {
    if let obs = memoryWarningObserver {
      NotificationCenter.default.removeObserver(obs)
      memoryWarningObserver = nil
    }
    imageCache.dispose()
    pdfSnapshotCache.dispose()
    _ = liveWidgetTiles.dispose()
    resolvedTextures.removeAll()
    resolvedUvRects.removeAll()
    hasVisibleHdr = false
    textureHeadrooms.removeAll()
    textureViews.removeAll()
    lastReportedStatuses.removeAll()
    quadBuffers = [nil, nil, nil]
  }

  private func reportStatus(sha256: String, pageIndex: UInt32?, status: String) {
    let normSha = sha256.lowercased()
    guard !normSha.isEmpty else { return }
    let key = pageIndex.map { "\(normSha):\($0)" } ?? normSha
    if lastReportedStatuses[key] == status { return }
    lastReportedStatuses[key] = status
    onAssetStatusChange?(normSha, pageIndex, status)
  }

  private func resolveAsset(_ asset: CanvasImageAssetDescriptor?, epoch: UInt64) -> (UInt32, MTLTexture?, LiveWidgetUvRect?) {
    guard let asset else {
      return (Self.stateMissing, nil, nil)
    }
    switch asset.kind {
    case .media_image:
      let (s, t) = imageCache.resolve(asset)
      return (s, t, nil)
    case .media_pdf_page:
      let (s, t) = pdfSnapshotCache.resolvePdfPage(asset)
      return (s, t, nil)
    case .widget_html:
      if let nodeId = asset.node_id, let tile = liveWidgetTiles.resolve(nodeId: nodeId) {
        return (Self.stateTexture, tile.texture, tile.uvRect)
      }
      let (s, t) = pdfSnapshotCache.resolveWidgetSnapshot(asset, epoch: epoch)
      return (s, t, nil)
    case .widget_snapshot:
      let (s, t) = pdfSnapshotCache.resolveWidgetSnapshot(asset, epoch: epoch)
      return (s, t, nil)
    }
  }

  private func ensureQuadBuffer(bytes: Int, slot: Int) -> MTLBuffer? {
    if let existing = quadBuffers[slot], existing.length >= bytes {
      return existing
    }
    var capacity = max(4096, quadBuffers[slot]?.length ?? 4096)
    while capacity < bytes { capacity *= 2 }
    let next = device.makeBuffer(length: capacity, options: .storageModeShared)
    quadBuffers[slot] = next
    return next
  }
}
