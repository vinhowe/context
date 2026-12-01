import CoreGraphics
import Foundation
import MetalKit
import UIKit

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
  private static let maxCachedTextures = 64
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
  private let isLinearTarget: Bool
  private let pipeline: MTLRenderPipelineState
  private let sampler: MTLSamplerState
  private let fallbackTexture: MTLTexture
  private let blobCache: BlobCache
  private let pdfRasterizer: PdfRasterizer
  private let onNeedsRedraw: @MainActor () -> Void
  private let onAssetStatusChange: (@MainActor (_ sha256: String, _ pageIndex: UInt32?, _ status: String) -> Void)?

  private var quadBuffer: MTLBuffer?
  private var resolvedTextures: [MTLTexture] = []
  private var textureHeadrooms: [ObjectIdentifier: Float] = [:]
  private var lastReportedStatuses: [String: String] = [:]

  private var imageTextures: [String: MTLTexture] = [:]
  private var imageLru: [String] = []
  private var imageFailedStates: [String: AssetStatus] = [:]
  private var inFlightImages: Set<String> = []

  private var pdfBuckets: [String: (bucket: Int, texture: MTLTexture)] = [:]
  private var pdfLru: [String] = []
  private var pdfFailedStates: [String: AssetStatus] = [:]

  private var snapshotTextures: [String: MTLTexture] = [:]
  private var snapshotLru: [String] = []
  private var snapshotFailed: Set<String> = []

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
    samplerDesc.mipFilter = .notMipmapped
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
    self.isLinearTarget = pixelFormat == .rgba16Float || pixelFormat == .rgba32Float
    self.pipeline = pipelineState
    self.sampler = samplerState
    self.fallbackTexture = fbTex
    self.blobCache = blobCache
    self.pdfRasterizer = pdfRasterizer
    self.onNeedsRedraw = onNeedsRedraw
    self.onAssetStatusChange = onAssetStatusChange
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

  func prepareFrame(frame: CanvasFrameView, assets: [CanvasImageAssetDescriptor]) {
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
    guard let buf = ensureQuadBuffer(bytes: totalBytes) else {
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
    guard !resolvedTextures.isEmpty, let buf = quadBuffer else { return [] }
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
      let buf = quadBuffer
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

  func dispose() {
    resolvedTextures.removeAll()
    textureHeadrooms.removeAll()
    imageTextures.removeAll()
    imageLru.removeAll()
    imageFailedStates.removeAll()
    inFlightImages.removeAll()
    pdfBuckets.removeAll()
    pdfLru.removeAll()
    pdfFailedStates.removeAll()
    snapshotTextures.removeAll()
    snapshotLru.removeAll()
    snapshotFailed.removeAll()
    lastReportedStatuses.removeAll()
    quadBuffer = nil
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
      let cache = blobCache
      Task { @MainActor [weak self] in
        let result = await cache.fetch(sha256: rawSha)
        guard let self else { return }
        self.inFlightImages.remove(rawSha)
        switch result {
        case .missing:
          self.imageFailedStates[rawSha] = .missing(Date())
          self.reportStatus(sha256: rawSha, pageIndex: nil, status: "missing")
          self.onNeedsRedraw()
        case .corrupt:
          self.imageFailedStates[rawSha] = .corrupt
          self.reportStatus(sha256: rawSha, pageIndex: nil, status: "error")
          self.onNeedsRedraw()
        case .loaded(let data, _):
          let cgImage = await Task.detached(priority: .userInitiated) {
            BlobCache.decodeOrientedCGImage(from: data)
          }.value
          guard let cgImage, let tex = self.makeTexture(from: cgImage) else {
            self.imageFailedStates[rawSha] = .corrupt
            self.reportStatus(sha256: rawSha, pageIndex: nil, status: "error")
            self.onNeedsRedraw()
            return
          }
          self.imageFailedStates.removeValue(forKey: rawSha)
          self.storeImageTexture(tex, for: rawSha)
          self.reportStatus(sha256: rawSha, pageIndex: nil, status: "loaded")
          self.onNeedsRedraw()
        }
      }
    }
    reportStatus(sha256: rawSha, pageIndex: nil, status: "loading")
    return (Self.stateLoading, nil)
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
        guard let self, let tex = self.makeTexture(from: cgImage) else {
          self?.pdfFailedStates[key] = .corrupt
          self?.reportStatus(sha256: rawSha, pageIndex: pageIndex, status: "error")
          self?.onNeedsRedraw()
          return
        }
        self.pdfFailedStates.removeValue(forKey: key)
        self.storePdfTexture(tex, bucket: readyBucket, for: key)
        self.reportStatus(sha256: rawSha, pageIndex: pageIndex, status: "loaded")
        self.onNeedsRedraw()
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
    guard let data = Data(base64Encoded: b64),
      let cgImage = BlobCache.decodeOrientedCGImage(from: data),
      let tex = makeTexture(from: cgImage)
    else {
      snapshotFailed.insert(url)
      return (Self.stateCorrupt, nil)
    }
    storeSnapshotTexture(tex, for: url)
    return (Self.stateTexture, tex)
  }

  // MARK: - Texture Upload (Extended Linear RGBA16F for HDR/Wide-Gamut, Hardware sRGB for SDR)

  func makeTexture(from cgImage: CGImage) -> MTLTexture? {
    let w = cgImage.width
    let h = cgImage.height
    guard w > 0, h > 0 else { return nil }

    if isLinearTarget && BlobCache.isWideOrHdr(cgImage),
      let hdrTex = makeExtendedLinearFloatTexture(from: cgImage, width: w, height: h)
    {
      return hdrTex
    }

    let bytesPerRow = w * 4
    let colorSpace = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
    let bitmapInfo = CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue
    guard
      let ctx = CGContext(
        data: nil,
        width: w,
        height: h,
        bitsPerComponent: 8,
        bytesPerRow: bytesPerRow,
        space: colorSpace,
        bitmapInfo: bitmapInfo
      ),
      let rawData = ctx.data
    else {
      return nil
    }

    ctx.clear(CGRect(x: 0, y: 0, width: w, height: h))
    // Identity CTM: Quartz CGBitmapContext places top of cgImage at memory row 0 (Metal uv.y = 0).
    ctx.draw(cgImage, in: CGRect(x: 0, y: 0, width: w, height: h))

    let pixelFormat: MTLPixelFormat = isLinearTarget ? .bgra8Unorm_srgb : .bgra8Unorm
    let desc = MTLTextureDescriptor.texture2DDescriptor(
      pixelFormat: pixelFormat,
      width: w,
      height: h,
      mipmapped: false
    )
    desc.storageMode = .shared
    desc.usage = .shaderRead
    guard let texture = device.makeTexture(descriptor: desc) else {
      return nil
    }
    texture.replace(
      region: MTLRegionMake2D(0, 0, w, h),
      mipmapLevel: 0,
      withBytes: rawData,
      bytesPerRow: bytesPerRow
    )
    return texture
  }

  private func makeExtendedLinearFloatTexture(from cgImage: CGImage, width w: Int, height h: Int) -> MTLTexture? {
    guard let colorSpace = CGColorSpace(name: CGColorSpace.extendedLinearSRGB) else { return nil }
    let bytesPerRow = w * 8
    let bitmapInfo =
      CGImageAlphaInfo.premultipliedLast.rawValue
      | CGBitmapInfo.floatComponents.rawValue
      | CGBitmapInfo.byteOrder16Little.rawValue
    guard
      let ctx = CGContext(
        data: nil,
        width: w,
        height: h,
        bitsPerComponent: 16,
        bytesPerRow: bytesPerRow,
        space: colorSpace,
        bitmapInfo: bitmapInfo
      ),
      let rawData = ctx.data
    else {
      return nil
    }

    ctx.clear(CGRect(x: 0, y: 0, width: w, height: h))
    ctx.draw(cgImage, in: CGRect(x: 0, y: 0, width: w, height: h))

    let measuredPeakP3 = Self.measurePeakDisplayP3Headroom(
      rawFloat16RGBA: rawData,
      pixelCount: w * h
    )
    let rawHeadroom = max(Float(cgImage.contentHeadroom), measuredPeakP3)
    // Ignore tiny rounding noise (~1.01) on Display P3 SDR images so SDR assets stay un-tonemapped.
    let sourceHeadroom: Float = rawHeadroom > 1.03 ? rawHeadroom : 1.0

    let desc = MTLTextureDescriptor.texture2DDescriptor(
      pixelFormat: .rgba16Float,
      width: w,
      height: h,
      mipmapped: false
    )
    desc.storageMode = .shared
    desc.usage = .shaderRead
    guard let texture = device.makeTexture(descriptor: desc) else { return nil }
    texture.replace(
      region: MTLRegionMake2D(0, 0, w, h),
      mipmapLevel: 0,
      withBytes: rawData,
      bytesPerRow: bytesPerRow
    )
    textureHeadrooms[ObjectIdentifier(texture)] = sourceHeadroom
    return texture
  }

  private static func measurePeakDisplayP3Headroom(
    rawFloat16RGBA: UnsafeMutableRawPointer,
    pixelCount: Int
  ) -> Float {
    guard pixelCount > 0 else { return 1.0 }
    let ptr = rawFloat16RGBA.assumingMemoryBound(to: Float16.self)
    let stridePx = pixelCount > 1_000_000 ? 4 : 1
    var peakP3: Float = 1.0
    var px = 0
    while px < pixelCount {
      let base = px * 4
      let a = Float(ptr[base + 3])
      if a > 0.01 {
        let invA = 1.0 / a
        let r = Float(ptr[base]) * invA
        let g = Float(ptr[base + 1]) * invA
        let b = Float(ptr[base + 2]) * invA
        let pr = 0.8224620 * r + 0.1775380 * g
        let pg = 0.0331942 * r + 0.9668058 * g
        let pb = 0.0170826 * r + 0.0723974 * g + 0.9105200 * b
        let m = max(pr, max(pg, pb))
        if m.isFinite && m > peakP3 { peakP3 = m }
      }
      px += stridePx
    }
    return min(peakP3, 64.0)
  }

  // MARK: - LRU & Buffer Helpers

  private func storeImageTexture(_ tex: MTLTexture, for key: String) {
    if let prev = imageTextures[key], ObjectIdentifier(prev) != ObjectIdentifier(tex) {
      textureHeadrooms.removeValue(forKey: ObjectIdentifier(prev))
    }
    imageTextures[key] = tex
    touchLru(&imageLru, key: key)
    while imageLru.count > Self.maxCachedTextures {
      let oldest = imageLru.removeFirst()
      if let evicted = imageTextures.removeValue(forKey: oldest) {
        textureHeadrooms.removeValue(forKey: ObjectIdentifier(evicted))
      }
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

  private func ensureQuadBuffer(bytes: Int) -> MTLBuffer? {
    if let existing = quadBuffer, existing.length >= bytes {
      return existing
    }
    var capacity = max(4096, quadBuffer?.length ?? 4096)
    while capacity < bytes { capacity *= 2 }
    quadBuffer = device.makeBuffer(length: capacity, options: .storageModeShared)
    return quadBuffer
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
