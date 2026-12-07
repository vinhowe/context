import CoreGraphics
import ImageIO
import Metal
import UIKit
import XCTest
@testable import CanvasIPad

final class ImageMemoryTests: XCTestCase {
  private func makeJpegData(width: Int, height: Int, orientation: UInt32 = 1) -> Data {
    let colorSpace = CGColorSpaceCreateDeviceRGB()
    let info = CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue
    guard
      let ctx = CGContext(
        data: nil,
        width: width,
        height: height,
        bitsPerComponent: 8,
        bytesPerRow: width * 4,
        space: colorSpace,
        bitmapInfo: info
      )
    else {
      return Data()
    }
    ctx.setFillColor(red: 0.2, green: 0.6, blue: 0.9, alpha: 1.0)
    ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
    guard let img = ctx.makeImage() else { return Data() }
    let out = NSMutableData()
    guard
      let dest = CGImageDestinationCreateWithData(
        out as CFMutableData,
        "public.jpeg" as CFString,
        1,
        nil
      )
    else {
      return Data()
    }
    let props: [CFString: Any] = [
      kCGImagePropertyOrientation: orientation,
      kCGImageDestinationLossyCompressionQuality: 0.85,
    ]
    CGImageDestinationAddImage(dest, img, props as CFDictionary)
    CGImageDestinationFinalize(dest)
    return out as Data
  }

  func testDecodeOrientedCGImageDownsamplesOversizedAndOrientsSinglePass() throws {
    // 600x300 landscape JPEG with EXIF orientation 6 (rotate 90 CW -> 300x600 portrait),
    // capped to maxPixelSize 120 -> should decode directly to ~60x120 portrait without full-size decode.
    let jpeg = makeJpegData(width: 600, height: 300, orientation: 6)
    let decoded = try XCTUnwrap(BlobCache.decodeOrientedCGImage(from: jpeg, maxPixelSize: 120))
    XCTAssertLessThanOrEqual(max(decoded.width, decoded.height), 120)
    XCTAssertLessThan(decoded.width, decoded.height, "EXIF orientation 6 should swap dimensions")
  }

  func testMetalTextureUploaderClampsHdrToMaxHdrImageDimAndEstimatesBytes() throws {
    guard let device = MTLCreateSystemDefaultDevice() else {
      throw XCTSkip("Metal device unavailable")
    }
    let extSpace = try XCTUnwrap(CGColorSpace(name: CGColorSpace.extendedLinearSRGB))
    let hdrInfo =
      CGImageAlphaInfo.premultipliedLast.rawValue
      | CGBitmapInfo.floatComponents.rawValue
      | CGBitmapInfo.byteOrder16Little.rawValue
    let srcW = 2400
    let srcH = 1200
    guard
      let ctx = CGContext(
        data: nil,
        width: srcW,
        height: srcH,
        bitsPerComponent: 16,
        bytesPerRow: srcW * 8,
        space: extSpace,
        bitmapInfo: hdrInfo
      ),
      let hdrCg = ctx.makeImage()
    else {
      XCTFail("Failed to build oversized HDR CGImage")
      return
    }

    let queue = device.makeCommandQueue()
    let (tex, _) = try XCTUnwrap(
      MetalTextureUploader.buildTextureOffMainThread(
        from: hdrCg,
        device: device,
        uploadQueue: queue,
        isLinearTarget: true
      )
    )
    XCTAssertEqual(tex.pixelFormat, .rgba16Float)
    XCTAssertLessThanOrEqual(max(tex.width, tex.height), BlobCache.maxHdrImageDim)
    XCTAssertEqual(tex.width, BlobCache.maxHdrImageDim)
    XCTAssertEqual(tex.height, BlobCache.maxHdrImageDim / 2)

    let estimated = MetalTextureUploader.estimatedTextureBytes(tex)
    let base = tex.width * tex.height * 8
    XCTAssertGreaterThanOrEqual(estimated, base)
    XCTAssertLessThanOrEqual(estimated, (base * 4) / 3 + 8)
  }

  @MainActor
  func testMemoryWarningTrimsCachedTextures() async throws {
    guard let device = MTLCreateSystemDefaultDevice(),
      let library = device.makeDefaultLibrary()
    else {
      throw XCTSkip("Metal device or default library unavailable")
    }
    let tmpDir = FileManager.default.temporaryDirectory
      .appendingPathComponent("canvas-mem-warn-\(UUID().uuidString)", isDirectory: true)
    defer { try? FileManager.default.removeItem(at: tmpDir) }
    let cache = BlobCache(cacheRootURL: tmpDir)

    let pass = try XCTUnwrap(
      MetalImagePass(
        device: device,
        library: library,
        pixelFormat: .rgba16Float,
        blobCache: cache,
        onNeedsRedraw: {}
      )
    )
    defer { pass.dispose() }

    var shas: [String] = []
    for i in 0..<4 {
      let data = makeJpegData(width: 16 + i, height: 16)
      let sha = BlobCache.sha256Hex(data)
      _ = await cache.putLocal(sha256: sha, data: data)
      shas.append(sha)
    }

    let assets = shas.enumerated().map { idx, sha in
      CanvasImageAssetDescriptor(
        texture_id: UInt32(idx + 1),
        kind: .media_image,
        sha256: sha,
        mime: "image/jpeg",
        page_index: nil,
        data_url: nil,
        world_width: 100,
        world_height: 100,
        target_px_w: 100,
        target_px_h: 100
      )
    }
    let quad = [Float](repeating: 0, count: MetalImagePass.floatsPerQuad)
    pass.prepareRawQuadsForTesting(quads: quad, assets: assets)

    let deadline = Date().addingTimeInterval(5.0)
    while Date() < deadline {
      if shas.allSatisfy({ pass.debugHasImageTexture(sha256: $0) }) { break }
      try await Task.sleep(nanoseconds: 50_000_000)
    }
    XCTAssertTrue(shas.allSatisfy { pass.debugHasImageTexture(sha256: $0) })

    pass.handleMemoryWarning()
    let remaining = shas.filter { pass.debugHasImageTexture(sha256: $0) }.count
    XCTAssertLessThanOrEqual(remaining, 2, "Memory warning should trim image cache to <= 2 textures")
  }

  func testPhotoLodPolicyBucketsHysteresisAndCeiling() {
    XCTAssertEqual(PhotoLodPolicy.selectBucket(targetPxW: 64, targetPxH: 48), 128)
    XCTAssertEqual(PhotoLodPolicy.selectBucket(targetPxW: 128, targetPxH: 96), 128)
    XCTAssertEqual(PhotoLodPolicy.selectBucket(targetPxW: 180, targetPxH: 120), 256)
    XCTAssertEqual(PhotoLodPolicy.selectBucket(targetPxW: 256, targetPxH: 120), 256)
    XCTAssertEqual(PhotoLodPolicy.selectBucket(targetPxW: 257, targetPxH: 120), 512)
    XCTAssertEqual(PhotoLodPolicy.selectBucket(targetPxW: 1900, targetPxH: 1000), 2048)
    XCTAssertEqual(PhotoLodPolicy.selectBucket(targetPxW: 8000, targetPxH: 6000), 4096)
    XCTAssertEqual(PhotoLodPolicy.selectBucket(targetPxW: 0, targetPxH: 0), 1024)

    // Within 1.15x hysteresis of 512 (<= 588px) -> do not thrash upgrade.
    XCTAssertNil(
      PhotoLodPolicy.upgradeBucketIfNeeded(
        currentBucket: 512,
        reachedCeiling: false,
        targetPxW: 560,
        targetPxH: 400
      )
    )
    // Past 1.15x hysteresis (> 588px) -> upgrade to 1024.
    XCTAssertEqual(
      PhotoLodPolicy.upgradeBucketIfNeeded(
        currentBucket: 512,
        reachedCeiling: false,
        targetPxW: 620,
        targetPxH: 400
      ),
      1024
    )
    // Already at native/HDR ceiling -> never re-decode even when zoomed way in.
    XCTAssertNil(
      PhotoLodPolicy.upgradeBucketIfNeeded(
        currentBucket: 512,
        reachedCeiling: true,
        targetPxW: 3000,
        targetPxH: 2000
      )
    )
    // Zooming out -> never downgrade-decode (hardware mipmaps handle it).
    XCTAssertNil(
      PhotoLodPolicy.upgradeBucketIfNeeded(
        currentBucket: 1024,
        reachedCeiling: false,
        targetPxW: 200,
        targetPxH: 150
      )
    )
  }

  @MainActor
  func testMetalImagePassUpgradesPhotoLodWithoutPlaceholderFlash() async throws {
    guard let device = MTLCreateSystemDefaultDevice(),
      let library = device.makeDefaultLibrary()
    else {
      throw XCTSkip("Metal device or default library unavailable")
    }
    let tmpDir = FileManager.default.temporaryDirectory
      .appendingPathComponent("canvas-lod-upgrade-\(UUID().uuidString)", isDirectory: true)
    defer { try? FileManager.default.removeItem(at: tmpDir) }
    let cache = BlobCache(cacheRootURL: tmpDir)

    let pass = try XCTUnwrap(
      MetalImagePass(
        device: device,
        library: library,
        pixelFormat: .rgba16Float,
        blobCache: cache,
        upgradeDebounceNs: 0,
        onNeedsRedraw: {}
      )
    )
    defer { pass.dispose() }

    let jpeg = makeJpegData(width: 1200, height: 800)
    let sha = BlobCache.sha256Hex(jpeg)
    _ = await cache.putLocal(sha256: sha, data: jpeg)

    var quad = [Float](repeating: 0, count: MetalImagePass.floatsPerQuad)
    quad[11] = Float(bitPattern: 1)

    let lowAsset = CanvasImageAssetDescriptor(
      texture_id: 1,
      kind: .media_image,
      sha256: sha,
      mime: "image/jpeg",
      page_index: nil,
      data_url: nil,
      world_width: 300,
      world_height: 200,
      target_px_w: 200,
      target_px_h: 133
    )
    pass.prepareRawQuadsForTesting(quads: quad, assets: [lowAsset])

    let deadline1 = Date().addingTimeInterval(5.0)
    while Date() < deadline1 {
      if pass.debugImageLodBucket(sha256: sha) == 256 { break }
      try await Task.sleep(nanoseconds: 25_000_000)
    }
    XCTAssertEqual(pass.debugImageLodBucket(sha256: sha), 256)
    let lowSize = try XCTUnwrap(pass.debugImagePixelSize(sha256: sha))
    XCTAssertLessThanOrEqual(max(lowSize.0, lowSize.1), 256)

    // Zoom in past hysteresis -> must keep rendering texture (no loading flash) while upgrading to 1024.
    let highAsset = CanvasImageAssetDescriptor(
      texture_id: 1,
      kind: .media_image,
      sha256: sha,
      mime: "image/jpeg",
      page_index: nil,
      data_url: nil,
      world_width: 300,
      world_height: 200,
      target_px_w: 900,
      target_px_h: 600
    )
    pass.prepareRawQuadsForTesting(quads: quad, assets: [highAsset])
    let duringUpgradeFlags = pass.debugPreparedQuadFlags()
    XCTAssertEqual(
      duringUpgradeFlags.first.map { $0 & MetalImagePass.stateMask },
      MetalImagePass.stateTexture,
      "Upgrading LOD must keep showing the resident lower-res texture instead of flashing loading"
    )

    let deadline2 = Date().addingTimeInterval(5.0)
    while Date() < deadline2 {
      if pass.debugImageLodBucket(sha256: sha) == 1024 { break }
      try await Task.sleep(nanoseconds: 25_000_000)
    }
    XCTAssertEqual(pass.debugImageLodBucket(sha256: sha), 1024)
    let highSize = try XCTUnwrap(pass.debugImagePixelSize(sha256: sha))
    XCTAssertGreaterThan(max(highSize.0, highSize.1), 512)
  }
}
