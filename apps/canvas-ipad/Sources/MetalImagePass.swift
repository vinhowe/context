import CoreGraphics
import Foundation
import MetalKit
import UIKit

private struct MetalSendableBox<T>: @unchecked Sendable {
  let value: T
}

/// `@MainActor` Metal textured-quad pass (`DRAW_OP_IMAGE = 3`) reconciling `CanvasImageAssetDescriptor`
/// entries against `BlobCache`, `PdfRasterizer`, and safe widget PNG/JPEG/WebP snapshot data URLs.
@MainActor
final class MetalImagePass {
  static let floatsPerQuad = 16
  static let stateMask: UInt32 = 0x3
  static let stateTexture: UInt32 = 0
  static let stateLoading: UInt32 = 1
  static let stateMissing: UInt32 = 2
  static let stateCorrupt: UInt32 = 3
  private static let maxInFlightSlots = 3
  private static let maxCachedTextures = 64
  private static let maxCachedImageBytes = 256 * 1024 * 1024
  private static let maxSnapshotBytes = 512 * 1024
  private static let missingRetryCooldownSec: TimeInterval = 4.0

  private struct ImageEdrUniforms {
    var sourceHeadroom: Float
    var displayHeadroom: Float
    var pad: SIMD2<Float> = .zero
  }

  private enum AssetStatus {
    case missing(Date)
    case corrupt
  }

  private let device: MTLDevice
  private let uploadQueue: MTLCommandQueue?
  private let isLinearTarget: Bool
  private let pipeline: MTLRenderPipelineState
  private let sampler: MTLSamplerState
  private let fallbackTexture: MTLTexture
  private let blobCache: BlobCache
  private let pdfRasterizer: PdfRasterizer
  private let onNeedsRedraw: @MainActor () -> Void
  private let onAssetStatusChange: (@MainActor (_ sha256: String, _ pageIndex: UInt32?, _ status: String) -> Void)?

  private var quadBuffers: [MTLBuffer?] = [nil, nil, nil]
  private var activeQuadSlot: Int = 0
  private var resolvedTextures: [MTLTexture] = []
  private var textureHeadrooms: [ObjectIdentifier: Float] = [:]
  private var lastReportedStatuses: [String: String] = [:]

  private var imageTextures: [String: MTLTexture] = [:]
  private var imageLru: [String] = []
  private var imageBytesByKey: [String: Int] = [:]
  private var totalImageBytes = 0
  private var imageFailedStates: [String: AssetStatus] = [:]
  private var pendingImageQueue: [String] = []
  private var inFlightImages: Set<String> = []
  private var activeImageDecode: String?

  private var pdfBuckets: [String: (bucket: Int, texture: MTLTexture)] = [:]
  private var pdfLru: [String] = []
  private var pdfFailedStates: [String: AssetStatus] = [:]

  private var snapshotTextures: [String: MTLTexture] = [:]
  private var snapshotLru: [String] = []
  private var snapshotFailed: Set<String> = []
  private var inFlightSnapshots: Set<String> = []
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
    onNeedsRedraw: @escaping @MainActor () -> Void,
    onAssetStatusChange: (@MainActor (_ sha256: String, _ pageIndex: UInt32?, _ status: String) -> Void)? = nil
  ) {
    guard
      let vsFunc = library.makeFunction(name: "image_vs"),
      let fsFunc = library.makeFunction(name: "image_fs")
    else {
      return nil
    }
    let desc = MTLRenderPipelineDescriptor()
    desc.vertexFunction = vsFunc
    desc.fragmentFunction = fsFunc
    let att = desc.colorAttachments[0]
    att?.pixelFormat = pixelFormat
    att?.isBlendingEnabled = true
    att?.rgbBlendOperation = .add
    att?.alphaBlendOperation = .add
    att?.sourceRGBBlendFactor = .one
    att?.destinationRGBBlendFactor = .oneMinusSourceAlpha
    att?.sourceAlphaBlendFactor = .one
    att?.destinationAlphaBlendFactor = .oneMinusSourceAlpha

    guard let pipelineState = try? device.makeRenderPipelineState(descriptor: desc) else {
      return nil
    }

    let samplerDesc = MTLSamplerDescriptor()
    samplerDesc.minFilter = .linear
    samplerDesc.magFilter = .linear
    samplerDesc.mipFilter = .linear
    samplerDesc.sAddressMode = .clampToEdge
    samplerDesc.tAddressMode = .clampToEdge
    guard let samplerState = device.makeSamplerState(descriptor: samplerDesc) else {
      return nil
    }

    let fbDesc = MTLTextureDescriptor.texture2DDescriptor(
      pixelFormat: .bgra8Unorm,
      width: 1,
      height: 1,
      mipmapped: false
    )
    fbDesc.storageMode = .shared
    fbDesc.usage = .shaderRead
    guard let fbTex = device.makeTexture(descriptor: fbDesc) else {
      return nil
    }
    let zeroPixel: [UInt8] = [0, 0, 0, 0]
    fbTex.replace(
      region: MTLRegionMake2D(0, 0, 1, 1),
      mipmapLevel: 0,
      withBytes: zeroPixel,
      bytesPerRow: 4
    )

    self.device = device
    self.uploadQueue = device.makeCommandQueue()
    self.isLinearTarget = pixelFormat == .rgba16Float || pixelFormat == .rgba32Float
    self.pipeline = pipelineState
    self.sampler = samplerState
    self.fallbackTexture = fbTex
    self.blobCache = blobCache
    self.pdfRasterizer = pdfRasterizer
    self.onNeedsRedraw = onNeedsRedraw
    self.onAssetStatusChange = onAssetStatusChange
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

  func prepareFrame(frame: CanvasFrameView, assets: [CanvasImageAssetDescriptor], slotIndex: Int = 0) {
    let slot = ((slotIndex % Self.maxInFlightSlots) + Self.maxInFlightSlots) % Self.maxInFlightSlots
    activeQuadSlot = slot
    var resolvedById: [UInt32: (UInt32, MTLTexture?)] = [:]
    resolvedById.reserveCapacity(assets.count)
    for item in assets {
      resolvedById[item.texture_id] = resolveAsset(item)
    }

    let quadCount = Int(frame.image_quad_float_len) / Self.floatsPerQuad
    guard quadCount > 0, let srcPtr = frame.image_quad_ptr else {
      resolvedTextures.removeAll(keepingCapacity: true)
      return
    }

    let totalBytes = Int(frame.image_quad_float_len) * MemoryLayout<Float>.stride
    guard let buf = ensureQuadBuffer(bytes: totalBytes, slot: slot) else {
      resolvedTextures.removeAll(keepingCapacity: true)
      return
    }
    memcpy(buf.contents(), srcPtr, totalBytes)

    resolvedTextures.removeAll(keepingCapacity: true)
    resolvedTextures.reserveCapacity(quadCount)

    let rawContents = buf.contents()
    for idx in 0..<quadCount {
      let flagsOffset = (idx * Self.floatsPerQuad + 10) * MemoryLayout<UInt32>.stride
      let texIdOffset = (idx * Self.floatsPerQuad + 11) * MemoryLayout<UInt32>.stride
      let rawFlags = rawContents.load(fromByteOffset: flagsOffset, as: UInt32.self)
      let texId = rawContents.load(fromByteOffset: texIdOffset, as: UInt32.self) & 0x007f_ffff

      let resolved = resolvedById[texId]
      let state = Self.resolveQuadState(
        rawFlags: rawFlags,
        texId: texId,
        resolvedState: resolved?.0
      )
      let effectiveFlags = (rawFlags & ~Self.stateMask) | (state & Self.stateMask)
      rawContents.storeBytes(of: effectiveFlags, toByteOffset: flagsOffset, as: UInt32.self)
      let tex = state == Self.stateTexture ? resolved?.1 : nil
      resolvedTextures.append(tex ?? fallbackTexture)
    }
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
    imageTextures[sha256.lowercased()] != nil
  }

  func debugHasPdfTexture(sha256: String, pageIndex: UInt32) -> Bool {
    pdfBuckets["\(sha256.lowercased()):\(pageIndex)"] != nil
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
        image_assets_epoch: assets.isEmpty ? 0 : 1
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
      var edr = ImageEdrUniforms(
        sourceHeadroom: textureHeadrooms[runTexId] ?? 1.0,
        displayHeadroom: safeDisplayHeadroom
      )
      enc.setFragmentBytes(&edr, length: MemoryLayout<ImageEdrUniforms>.stride, index: 1)
      enc.setFragmentTexture(runTex, index: 0)
      enc.drawPrimitives(
        type: .triangle,
        vertexStart: 0,
        vertexCount: 6,
        instanceCount: end - runStart,
        baseInstance: runStart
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

  func handleMemoryWarning() {
    while imageLru.count > 2 {
      evictOldestImageTexture()
    }
    pdfBuckets.removeAll()
    pdfLru.removeAll()
    snapshotTextures.removeAll()
    snapshotLru.removeAll()
  }

  func dispose() {
    if let obs = memoryWarningObserver {
      NotificationCenter.default.removeObserver(obs)
      memoryWarningObserver = nil
    }
    resolvedTextures.removeAll()
    textureHeadrooms.removeAll()
    imageTextures.removeAll()
    imageLru.removeAll()
    imageBytesByKey.removeAll()
    totalImageBytes = 0
    imageFailedStates.removeAll()
    pendingImageQueue.removeAll()
    inFlightImages.removeAll()
    activeImageDecode = nil
    pdfBuckets.removeAll()
    pdfLru.removeAll()
    pdfFailedStates.removeAll()
    snapshotTextures.removeAll()
    snapshotLru.removeAll()
    snapshotFailed.removeAll()
    inFlightSnapshots.removeAll()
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

  // MARK: - Asset Resolution

  private func resolveAsset(_ asset: CanvasImageAssetDescriptor?) -> (UInt32, MTLTexture?) {
    guard let asset else {
      return (Self.stateMissing, nil)
    }
    switch asset.kind {
    case .media_image:
      return resolveMediaImage(asset)
    case .media_pdf_page:
      return resolvePdfPage(asset)
    case .widget_snapshot, .widget_html:
      return resolveWidgetSnapshot(asset)
    }
  }

  private func resolveMediaImage(_ asset: CanvasImageAssetDescriptor) -> (UInt32, MTLTexture?) {
    guard let rawSha = asset.sha256?.lowercased(), BlobCache.isValidSha256(rawSha) else {
      if let badSha = asset.sha256, !badSha.isEmpty {
        reportStatus(sha256: badSha, pageIndex: nil, status: "error")
      }
      return (Self.stateCorrupt, nil)
    }
    if let tex = imageTextures[rawSha] {
      touchLru(&imageLru, key: rawSha)
      reportStatus(sha256: rawSha, pageIndex: nil, status: "loaded")
      return (Self.stateTexture, tex)
    }
    if let failed = imageFailedStates[rawSha] {
      switch failed {
      case .corrupt:
        reportStatus(sha256: rawSha, pageIndex: nil, status: "error")
        return (Self.stateCorrupt, nil)
      case .missing(let failedAt):
        if Date().timeIntervalSince(failedAt) < Self.missingRetryCooldownSec {
          reportStatus(sha256: rawSha, pageIndex: nil, status: "missing")
          return (Self.stateMissing, nil)
        }
        imageFailedStates.removeValue(forKey: rawSha)
      }
    }
    if !inFlightImages.contains(rawSha) {
      inFlightImages.insert(rawSha)
      pendingImageQueue.append(rawSha)
      drainNextImageDecode()
    }
    reportStatus(sha256: rawSha, pageIndex: nil, status: "loading")
    return (Self.stateLoading, nil)
  }

  /// Strictly 1-at-a-time off-main-thread decode/upload so multiple large HDR photos never spike RAM simultaneously.
  private func drainNextImageDecode() {
    guard activeImageDecode == nil, !pendingImageQueue.isEmpty else { return }
    let rawSha = pendingImageQueue.removeFirst()
    activeImageDecode = rawSha
    let cache = blobCache
    let devBox = MetalSendableBox(value: device)
    let queueBox = MetalSendableBox(value: uploadQueue)
    let linearTarget = isLinearTarget
    Task { @MainActor [weak self] in
      let result = await cache.fetch(sha256: rawSha)
      guard let self else { return }
      switch result {
      case .missing:
        self.imageFailedStates[rawSha] = .missing(Date())
        self.reportStatus(sha256: rawSha, pageIndex: nil, status: "missing")
      case .corrupt:
        self.imageFailedStates[rawSha] = .corrupt
        self.reportStatus(sha256: rawSha, pageIndex: nil, status: "error")
      case .loaded(let data, _):
        let built = await Task.detached(priority: .userInitiated) {
          autoreleasepool { () -> MetalSendableBox<(MTLTexture, Float)>? in
            guard
              let cgImage = BlobCache.decodeOrientedCGImage(from: data),
              let result = MetalTextureUploader.buildTextureOffMainThread(
                from: cgImage,
                device: devBox.value,
                uploadQueue: queueBox.value,
                isLinearTarget: linearTarget
              )
            else {
              return nil
            }
            return MetalSendableBox(value: result)
          }
        }.value
        if let (tex, headroom) = built?.value {
          self.imageFailedStates.removeValue(forKey: rawSha)
          self.textureHeadrooms[ObjectIdentifier(tex)] = headroom
          self.storeImageTexture(tex, for: rawSha)
          self.reportStatus(sha256: rawSha, pageIndex: nil, status: "loaded")
        } else {
          self.imageFailedStates[rawSha] = .corrupt
          self.reportStatus(sha256: rawSha, pageIndex: nil, status: "error")
        }
      }
      self.inFlightImages.remove(rawSha)
      self.activeImageDecode = nil
      self.onNeedsRedraw()
      self.drainNextImageDecode()
    }
  }

  private func resolvePdfPage(_ asset: CanvasImageAssetDescriptor) -> (UInt32, MTLTexture?) {
    guard let rawSha = asset.sha256?.lowercased(),
      BlobCache.isValidSha256(rawSha),
      let pageIndex = asset.page_index
    else {
      if let badSha = asset.sha256, !badSha.isEmpty {
        reportStatus(sha256: badSha, pageIndex: asset.page_index, status: "error")
      }
      return (Self.stateCorrupt, nil)
    }
    let key = "\(rawSha):\(pageIndex)"
    let (bucket, _, _) = PdfRasterizer.bucketedTargetSize(
      worldWidth: asset.world_width,
      worldHeight: asset.world_height,
      targetPxW: asset.target_px_w,
      targetPxH: asset.target_px_h
    )

    let prior = pdfBuckets[key]
    if let prior, prior.bucket >= bucket {
      pdfRasterizer.cancelPending(sha256: rawSha, pageIndex: Int(pageIndex))
      touchLru(&pdfLru, key: key)
      reportStatus(sha256: rawSha, pageIndex: pageIndex, status: "loaded")
      return (Self.stateTexture, prior.texture)
    }

    if prior == nil, let failed = pdfFailedStates[key] {
      switch failed {
      case .corrupt:
        reportStatus(sha256: rawSha, pageIndex: pageIndex, status: "error")
        return (Self.stateCorrupt, nil)
      case .missing(let failedAt):
        if Date().timeIntervalSince(failedAt) < Self.missingRetryCooldownSec {
          reportStatus(sha256: rawSha, pageIndex: pageIndex, status: "missing")
          return (Self.stateMissing, nil)
        }
        pdfFailedStates.removeValue(forKey: key)
      }
    }

    pdfRasterizer.requestPageCGImage(
      sha256: rawSha,
      pageIndex: Int(pageIndex),
      worldWidth: asset.world_width,
      worldHeight: asset.world_height,
      targetPxW: asset.target_px_w,
      targetPxH: asset.target_px_h,
      hasPriorTexture: prior != nil,
      blobCache: blobCache,
      onReady: { [weak self] readyBucket, cgImage in
        guard let self else { return }
        let devBox = MetalSendableBox(value: self.device)
        let queueBox = MetalSendableBox(value: self.uploadQueue)
        let imgBox = MetalSendableBox(value: cgImage)
        let linearTarget = self.isLinearTarget
        Task { @MainActor [weak self] in
          let built = await Task.detached(priority: .userInitiated) {
            autoreleasepool { () -> MetalSendableBox<(MTLTexture, Float)>? in
              guard let res = MetalTextureUploader.buildTextureOffMainThread(
                from: imgBox.value,
                device: devBox.value,
                uploadQueue: queueBox.value,
                isLinearTarget: linearTarget
              ) else {
                return nil
              }
              return MetalSendableBox(value: res)
            }
          }.value
          guard let self else { return }
          guard let (tex, headroom) = built?.value else {
            self.pdfFailedStates[key] = .corrupt
            self.reportStatus(sha256: rawSha, pageIndex: pageIndex, status: "error")
            self.onNeedsRedraw()
            return
          }
          self.pdfFailedStates.removeValue(forKey: key)
          self.textureHeadrooms[ObjectIdentifier(tex)] = headroom
          self.storePdfTexture(tex, bucket: readyBucket, for: key)
          self.reportStatus(sha256: rawSha, pageIndex: pageIndex, status: "loaded")
          self.onNeedsRedraw()
        }
      },
      onStatus: { [weak self] status in
        guard let self else { return }
        self.pdfFailedStates[key] = (status == .corrupt) ? .corrupt : .missing(Date())
        self.reportStatus(sha256: rawSha, pageIndex: pageIndex, status: (status == .corrupt) ? "error" : "missing")
        self.onNeedsRedraw()
      }
    )

    if let prior {
      // Keep prior resolution bucket visible while new zoom bucket debounces/rasterizes.
      touchLru(&pdfLru, key: key)
      reportStatus(sha256: rawSha, pageIndex: pageIndex, status: "loaded")
      return (Self.stateTexture, prior.texture)
    }
    reportStatus(sha256: rawSha, pageIndex: pageIndex, status: "loading")
    return (Self.stateLoading, nil)
  }

  private func resolveWidgetSnapshot(_ asset: CanvasImageAssetDescriptor) -> (UInt32, MTLTexture?) {
    guard let url = asset.data_url, !url.isEmpty else {
      return (Self.stateMissing, nil)
    }
    if let cached = snapshotTextures[url] {
      touchLru(&snapshotLru, key: url)
      return (Self.stateTexture, cached)
    }
    if snapshotFailed.contains(url) {
      return (Self.stateCorrupt, nil)
    }
    guard Self.isSafeSnapshotDataUrl(url),
      let comma = url.firstIndex(of: ",")
    else {
      snapshotFailed.insert(url)
      return (Self.stateCorrupt, nil)
    }
    let header = url[..<comma].lowercased()
    guard header == "data:image/png;base64"
      || header == "data:image/jpeg;base64"
      || header == "data:image/webp;base64"
      || header == "data:image/avif;base64"
    else {
      snapshotFailed.insert(url)
      return (Self.stateCorrupt, nil)
    }
    let b64 = String(url[url.index(after: comma)...])
    if !inFlightSnapshots.contains(url) {
      inFlightSnapshots.insert(url)
      let devBox = MetalSendableBox(value: device)
      let queueBox = MetalSendableBox(value: uploadQueue)
      let linearTarget = isLinearTarget
      Task { @MainActor [weak self] in
        let built = await Task.detached(priority: .userInitiated) {
          autoreleasepool { () -> MetalSendableBox<(MTLTexture, Float)>? in
            guard let data = Data(base64Encoded: b64),
              let cgImage = BlobCache.decodeOrientedCGImage(from: data),
              let res = MetalTextureUploader.buildTextureOffMainThread(
                from: cgImage,
                device: devBox.value,
                uploadQueue: queueBox.value,
                isLinearTarget: linearTarget
              )
            else {
              return nil
            }
            return MetalSendableBox(value: res)
          }
        }.value
        guard let self else { return }
        self.inFlightSnapshots.remove(url)
        if let (tex, headroom) = built?.value {
          self.textureHeadrooms[ObjectIdentifier(tex)] = headroom
          self.storeSnapshotTexture(tex, for: url)
        } else {
          self.snapshotFailed.insert(url)
        }
        self.onNeedsRedraw()
      }
    }
    return (Self.stateLoading, nil)
  }

  // MARK: - Texture Upload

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

  // MARK: - LRU & Buffer Helpers

  private func storeImageTexture(_ tex: MTLTexture, for key: String) {
    if let prev = imageTextures[key], ObjectIdentifier(prev) != ObjectIdentifier(tex) {
      textureHeadrooms.removeValue(forKey: ObjectIdentifier(prev))
    }
    if let oldBytes = imageBytesByKey[key] {
      totalImageBytes = max(0, totalImageBytes - oldBytes)
    }
    let bytes = MetalTextureUploader.estimatedTextureBytes(tex)
    imageTextures[key] = tex
    imageBytesByKey[key] = bytes
    totalImageBytes += bytes
    touchLru(&imageLru, key: key)
    while imageLru.count > Self.maxCachedTextures
      || (totalImageBytes > Self.maxCachedImageBytes && imageLru.count > 2)
    {
      evictOldestImageTexture()
    }
  }

  private func evictOldestImageTexture() {
    guard !imageLru.isEmpty else { return }
    let oldest = imageLru.removeFirst()
    if let oldBytes = imageBytesByKey.removeValue(forKey: oldest) {
      totalImageBytes = max(0, totalImageBytes - oldBytes)
    }
    if let evicted = imageTextures.removeValue(forKey: oldest) {
      textureHeadrooms.removeValue(forKey: ObjectIdentifier(evicted))
    }
  }

  private func storePdfTexture(_ tex: MTLTexture, bucket: Int, for key: String) {
    if let prev = pdfBuckets[key]?.texture, ObjectIdentifier(prev) != ObjectIdentifier(tex) {
      textureHeadrooms.removeValue(forKey: ObjectIdentifier(prev))
    }
    pdfBuckets[key] = (bucket: bucket, texture: tex)
    touchLru(&pdfLru, key: key)
    while pdfLru.count > Self.maxCachedTextures {
      let oldest = pdfLru.removeFirst()
      if let evicted = pdfBuckets.removeValue(forKey: oldest)?.texture {
        textureHeadrooms.removeValue(forKey: ObjectIdentifier(evicted))
      }
    }
  }

  private func storeSnapshotTexture(_ tex: MTLTexture, for key: String) {
    if let prev = snapshotTextures[key], ObjectIdentifier(prev) != ObjectIdentifier(tex) {
      textureHeadrooms.removeValue(forKey: ObjectIdentifier(prev))
    }
    snapshotTextures[key] = tex
    touchLru(&snapshotLru, key: key)
    while snapshotLru.count > Self.maxCachedTextures {
      let oldest = snapshotLru.removeFirst()
      if let evicted = snapshotTextures.removeValue(forKey: oldest) {
        textureHeadrooms.removeValue(forKey: ObjectIdentifier(evicted))
      }
    }
  }

  private func touchLru(_ lru: inout [String], key: String) {
    lru.removeAll { $0 == key }
    lru.append(key)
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

  // MARK: - Widget Snapshot URL Safety (Parity with WidgetOverlayView & canvas-schema)

  private static func hexNibble(_ byte: UInt8) -> UInt8? {
    switch byte {
    case 0x30...0x39: return byte - 0x30
    case 0x61...0x66: return byte - 0x61 + 10
    case 0x41...0x46: return byte - 0x41 + 10
    default: return nil
    }
  }

  private static func percentDecodeLossy(_ input: String) -> String {
    let bytes = Array(input.utf8)
    var out: [UInt8] = []
    out.reserveCapacity(bytes.count)
    var idx = 0
    while idx < bytes.count {
      if bytes[idx] == 0x25, idx + 2 < bytes.count,
        let d1 = hexNibble(bytes[idx + 1]),
        let d2 = hexNibble(bytes[idx + 2])
      {
        out.append((d1 << 4) | d2)
        idx += 3
      } else {
        out.append(bytes[idx])
        idx += 1
      }
    }
    return String(decoding: out, as: UTF8.self)
  }

  private static func isSafeSvgFragment(_ lower: String) -> Bool {
    let blocked = [
      "<script", "<foreignobject", "<iframe", "<object", "<embed",
      "<use", "<set", "<animate", "&#", "javascript:", "vbscript:",
      "data:text/html", "text/html",
    ]
    if blocked.contains(where: { lower.contains($0) }) {
      return false
    }
    return lower.range(of: "(?:^|[^a-z0-9_-])on[a-z]+\\s*=", options: .regularExpression) == nil
  }

  private static func isSafeInlineSvgHeader(_ headerLower: String) -> Bool {
    let parts = headerLower.split(separator: ";", omittingEmptySubsequences: false).map {
      $0.trimmingCharacters(in: .whitespacesAndNewlines)
    }
    guard parts.first == "data:image/svg+xml" else { return false }
    return parts.dropFirst().allSatisfy { param in
      !param.contains("base64") && (param == "charset=utf-8" || param == "utf8")
    }
  }

  static func isSafeSnapshotDataUrl(_ url: String) -> Bool {
    guard !url.isEmpty, url.utf8.count <= maxSnapshotBytes, let comma = url.firstIndex(of: ",")
    else {
      return false
    }
    let headerLower = url[..<comma].lowercased()
    let payload = String(url[url.index(after: comma)...])
    guard !payload.isEmpty else { return false }
    if headerLower == "data:image/png;base64"
      || headerLower == "data:image/jpeg;base64"
      || headerLower == "data:image/webp;base64"
      || headerLower == "data:image/avif;base64"
    {
      return payload.unicodeScalars.allSatisfy {
        ($0.value >= 65 && $0.value <= 90)
          || ($0.value >= 97 && $0.value <= 122)
          || ($0.value >= 48 && $0.value <= 57)
          || $0 == "+" || $0 == "/" || $0 == "="
      }
    }
    guard isSafeInlineSvgHeader(headerLower) else { return false }
    if !isSafeSvgFragment(payload.lowercased()) { return false }
    var cur = payload
    for _ in 0..<3 {
      let next = percentDecodeLossy(cur)
      if next == cur { break }
      if !isSafeSvgFragment(next.lowercased()) { return false }
      cur = next
    }
    return true
  }
}
