import CoreGraphics
import ImageIO
import Metal
import MetalKit
import UIKit
import XCTest
@testable import CanvasIPad

private final class StubBlobResponseBox: @unchecked Sendable {
  static let shared = StubBlobResponseBox()
  private let lock = NSLock()
  private var payload: (status: Int, data: Data) = (404, Data())

  func set(status: Int, data: Data) {
    lock.lock()
    defer { lock.unlock() }
    payload = (status, data)
  }

  func get() -> (status: Int, data: Data) {
    lock.lock()
    defer { lock.unlock() }
    return payload
  }
}

private final class StubBlobURLProtocol: URLProtocol, @unchecked Sendable {
  override class func canInit(with request: URLRequest) -> Bool {
    true
  }

  override class func canonicalRequest(for request: URLRequest) -> URLRequest {
    request
  }

  override func startLoading() {
    let (status, data) = StubBlobResponseBox.shared.get()
    if let url = request.url,
      let response = HTTPURLResponse(
        url: url,
        statusCode: status,
        httpVersion: nil,
        headerFields: nil
      )
    {
      client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
      client?.urlProtocol(self, didLoad: data)
    }
    client?.urlProtocolDidFinishLoading(self)
  }

  override func stopLoading() {}
}

@MainActor
private final class StatusLog {
  var events: [(sha256: String, pageIndex: UInt32?, status: String)] = []
}

@MainActor
final class TrackBTests: XCTestCase {
  private func makeTempDir() throws -> URL {
    let dir = FileManager.default.temporaryDirectory
      .appendingPathComponent("TrackBTests-\(UUID().uuidString)", isDirectory: true)
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    return dir
  }

  private func makePngData(width: Int = 64, height: Int = 48) -> Data {
    let format = UIGraphicsImageRendererFormat()
    format.scale = 1.0
    format.opaque = true
    format.preferredRange = .standard
    let renderer = UIGraphicsImageRenderer(size: CGSize(width: width, height: height), format: format)
    let image = renderer.image { ctx in
      ctx.cgContext.setFillColor(UIColor(red: 0.2, green: 0.5, blue: 0.85, alpha: 1.0).cgColor)
      ctx.cgContext.fill(CGRect(x: 0, y: 0, width: width, height: height))
    }
    return image.pngData() ?? Data()
  }

  private func makePdfData(pageCount: Int, pageSize: CGSize = CGSize(width: 600, height: 792)) -> Data {
    let bounds = CGRect(origin: .zero, size: pageSize)
    let renderer = UIGraphicsPDFRenderer(bounds: bounds)
    return renderer.pdfData { ctx in
      for page in 0..<pageCount {
        ctx.beginPage()
        ctx.cgContext.setFillColor(UIColor.white.cgColor)
        ctx.cgContext.fill(bounds)
        let label = NSString(string: "Page \(page + 1)")
        label.draw(
          at: CGPoint(x: 36, y: 36),
          withAttributes: [
            .font: UIFont.systemFont(ofSize: 20, weight: .bold),
            .foregroundColor: UIColor.black,
          ]
        )
      }
    }
  }

  private func makeExifRotatedJpegData(rawWidth: Int, rawHeight: Int, exifOrientation: UInt32) -> Data? {
    let format = UIGraphicsImageRendererFormat()
    format.scale = 1.0
    format.opaque = true
    let renderer = UIGraphicsImageRenderer(size: CGSize(width: rawWidth, height: rawHeight), format: format)
    let image = renderer.image { ctx in
      ctx.cgContext.setFillColor(UIColor.systemTeal.cgColor)
      ctx.cgContext.fill(CGRect(x: 0, y: 0, width: rawWidth, height: rawHeight))
    }
    guard let cgImage = image.cgImage,
      let outData = CFDataCreateMutable(nil, 0),
      let dest = CGImageDestinationCreateWithData(outData, "public.jpeg" as CFString, 1, nil)
    else {
      return nil
    }
    let props = [kCGImagePropertyOrientation: exifOrientation] as CFDictionary
    CGImageDestinationAddImage(dest, cgImage, props)
    guard CGImageDestinationFinalize(dest) else { return nil }
    return outData as Data
  }

  // MARK: - BlobCache Tests

  func testBlobCachePutFetchHashingMimeAndTamperRejection() async throws {
    let cacheDir = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: cacheDir) }

    let pngData = makePngData()
    let pngSha = BlobCache.sha256Hex(pngData)
    XCTAssertTrue(BlobCache.isValidSha256(pngSha))
    XCTAssertFalse(BlobCache.isValidSha256(pngSha.uppercased()))
    XCTAssertFalse(BlobCache.isValidSha256("abc"))
    XCTAssertEqual(BlobCache.detectMediaMime(pngData), "image/png")

    let pdfData = makePdfData(pageCount: 1)
    XCTAssertEqual(BlobCache.detectMediaMime(pdfData), "application/pdf")
    XCTAssertEqual(
      BlobCache.detectMediaMime(Data([0xFF, 0xD8, 0xFF, 0xE0])),
      "image/jpeg"
    )
    XCTAssertEqual(
      BlobCache.detectMediaMime(Data([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50])),
      "image/webp"
    )
    XCTAssertEqual(
      BlobCache.detectMediaMime(
        Data([0, 0, 0, 0x1C, 0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69, 0x66, 0, 0, 0, 0])
      ),
      "image/avif"
    )
    XCTAssertEqual(
      BlobCache.detectMediaMime(
        Data([
          0, 0, 0, 0x1C, 0x66, 0x74, 0x79, 0x70, 0x6D, 0x69, 0x66, 0x31,
          0, 0, 0, 0, 0x6D, 0x69, 0x61, 0x66, 0x61, 0x76, 0x69, 0x66,
        ])
      ),
      "image/avif"
    )
    XCTAssertNil(
      BlobCache.detectMediaMime(
        Data([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6D, 0x70, 0x34, 0x32, 0, 0, 0, 0])
      )
    )
    XCTAssertNil(BlobCache.detectMediaMime(Data("plain text".utf8)))

    let cache = BlobCache(
      baseURLProvider: { "http://127.0.0.1:9" },
      cacheRootURL: cacheDir
    )

    let wrongPut = await cache.putLocal(sha256: String(repeating: "0", count: 64), data: pngData)
    XCTAssertFalse(wrongPut)
    let stored = await cache.putLocal(sha256: pngSha, data: pngData)
    XCTAssertTrue(stored)

    let fetched = await cache.fetch(sha256: pngSha)
    XCTAssertEqual(fetched, .loaded(pngData, mime: "image/png"))

    let invalidShaFetch = await cache.fetch(sha256: "not-a-sha")
    XCTAssertEqual(invalidShaFetch, .corrupt)

    let missingSha = String(repeating: "b", count: 64)
    let missingFetch = await cache.fetch(sha256: missingSha)
    XCTAssertEqual(missingFetch, .missing)

    // Tamper the disk shard file and read from a cold BlobCache instance.
    let shardFile = cacheDir
      .appendingPathComponent(String(pngSha.prefix(2)), isDirectory: true)
      .appendingPathComponent(pngSha, isDirectory: false)
    XCTAssertTrue(FileManager.default.fileExists(atPath: shardFile.path))
    try Data("tampered-bytes".utf8).write(to: shardFile, options: [.atomic])

    let coldCache = BlobCache(
      baseURLProvider: { "http://127.0.0.1:9" },
      cacheRootURL: cacheDir
    )
    let tamperedResult = await coldCache.fetch(sha256: pngSha)
    XCTAssertEqual(tamperedResult, .missing)
    XCTAssertFalse(
      FileManager.default.fileExists(atPath: shardFile.path),
      "Tampered disk blob should be deleted on digest mismatch"
    )

    // Tampered remote response with valid 200 status must return .corrupt.
    let stubConfig = URLSessionConfiguration.ephemeral
    stubConfig.protocolClasses = [StubBlobURLProtocol.self]
    let stubSession = URLSession(configuration: stubConfig)
    StubBlobResponseBox.shared.set(status: 200, data: Data("corrupt-payload".utf8))
    let remoteCache = BlobCache(
      baseURLProvider: { "http://stub.local" },
      cacheRootURL: cacheDir,
      urlSession: stubSession
    )
    let remoteCorrupt = await remoteCache.fetch(sha256: String(repeating: "c", count: 64))
    XCTAssertEqual(remoteCorrupt, .corrupt)

    // EXIF orientation normalization (orientation 6 = 90 CW swaps 24x12 -> 12x24).
    let rotatedJpeg = try XCTUnwrap(makeExifRotatedJpegData(rawWidth: 24, rawHeight: 12, exifOrientation: 6))
    let decoded = try XCTUnwrap(BlobCache.decodeOrientedCGImage(from: rotatedJpeg))
    XCTAssertEqual(decoded.width, 12)
    XCTAssertEqual(decoded.height, 24)
  }

  // MARK: - PdfRasterizer & Page Range Tests

  func testPdfRasterizerInspectionBucketingSyncAndRangeParsing() throws {
    let pdfData = makePdfData(pageCount: 12, pageSize: CGSize(width: 600, height: 800))
    let pdfSha = BlobCache.sha256Hex(pdfData)

    let inspection = try XCTUnwrap(PdfRasterizer.inspectPdf(data: pdfData))
    XCTAssertEqual(inspection.pageCount, 12)
    XCTAssertEqual(inspection.pages.count, 12)
    XCTAssertEqual(inspection.pages[0], PdfPageMetrics(widthPt: 600, heightPt: 800))
    XCTAssertNil(PdfRasterizer.inspectPdf(data: Data("not-a-pdf".utf8)))

    XCTAssertEqual(
      PdfRasterizer.bucketedTargetSize(worldWidth: 600, worldHeight: 800, targetPxW: 120, targetPxH: 160).edgeBucket,
      256
    )
    XCTAssertEqual(
      PdfRasterizer.bucketedTargetSize(worldWidth: 600, worldHeight: 800, targetPxW: 260, targetPxH: 350).edgeBucket,
      512
    )
    XCTAssertEqual(
      PdfRasterizer.bucketedTargetSize(worldWidth: 600, worldHeight: 800, targetPxW: 600, targetPxH: 1024).edgeBucket,
      1024
    )
    XCTAssertEqual(
      PdfRasterizer.bucketedTargetSize(worldWidth: 600, worldHeight: 800, targetPxW: 1200, targetPxH: 1600).edgeBucket,
      2048
    )
    XCTAssertEqual(
      PdfRasterizer.bucketedTargetSize(worldWidth: 600, worldHeight: 800, targetPxW: 3000, targetPxH: 5000).edgeBucket,
      4096
    )

    let page0 = try XCTUnwrap(
      PdfRasterizer.shared.rasterizeSyncForTesting(
        sha256: pdfSha,
        data: pdfData,
        pageIndex: 0,
        pxW: 192,
        pxH: 256
      )
    )
    XCTAssertEqual(page0.width, 192)
    XCTAssertEqual(page0.height, 256)

    let page11 = PdfRasterizer.shared.rasterizeSyncForTesting(
      sha256: pdfSha,
      data: pdfData,
      pageIndex: 11,
      pxW: 192,
      pxH: 256
    )
    XCTAssertNotNil(page11)
    XCTAssertNil(
      PdfRasterizer.shared.rasterizeSyncForTesting(
        sha256: pdfSha,
        data: pdfData,
        pageIndex: -1,
        pxW: 192,
        pxH: 256
      )
    )
    XCTAssertNil(
      PdfRasterizer.shared.rasterizeSyncForTesting(
        sha256: pdfSha,
        data: pdfData,
        pageIndex: 12,
        pxW: 192,
        pxH: 256
      )
    )

    XCTAssertEqual(MediaImportCoordinator.parsePdfPageRange("1-3, 5, 11-12", maxPage: 12), [0, 1, 2, 4, 10, 11])
    XCTAssertEqual(MediaImportCoordinator.parsePdfPageRange("1-3, 2-4", maxPage: 12), [0, 1, 2, 3])
    XCTAssertNil(MediaImportCoordinator.parsePdfPageRange("", maxPage: 12))
    XCTAssertNil(MediaImportCoordinator.parsePdfPageRange("0-2", maxPage: 12))
    XCTAssertNil(MediaImportCoordinator.parsePdfPageRange("13", maxPage: 12))
    XCTAssertNil(MediaImportCoordinator.parsePdfPageRange("5-2", maxPage: 12))
  }

  // MARK: - Engine & MetalImagePass Parity Tests

  func testZOrderInterleavingMediaFlagsAndWidgetSnapshotQuads() throws {
    let bridge = CanvasEngineBridge(boardId: "test-track-b-zorder", autoStartSync: false)
    defer { bridge.dispose() }

    let imgSha = String(repeating: "a", count: 64)
    let pdfSha = String(repeating: "b", count: 64)
    let widgetSnapUrl = "data:image/png;base64,\(makePngData(width: 32, height: 32).base64EncodedString())"

    let cmd: [String: Any] = [
      "cmd": "replace_nodes",
      "remove": [] as [String],
      "insert": [
        [
          "id": "m-img",
          "parent": NSNull(),
          "bounds": ["x": 80.0, "y": 80.0, "width": 200.0, "height": 150.0],
          "rotation_rad": 0.0,
          "z_order": "a000001",
          "kind": [
            "type": "media",
            "source": ["kind": "image", "blob": imgSha, "mime": "image/png"],
            "is_locked": false,
          ],
        ],
        [
          "id": "ink-mid",
          "parent": NSNull(),
          "bounds": ["x": 140.0, "y": 110.0, "width": 120.0, "height": 40.0],
          "rotation_rad": 0.0,
          "z_order": "a000002",
          "kind": [
            "type": "ink",
            "origin": ["x": 140.0, "y": 120.0],
            "created_at_ms": 100,
            "color": ["l": 0.4, "c": 0.1, "h": 240.0, "a": 1.0],
            "base_width": 4.0,
            "points": [
              ["dx": 0.0, "dy": 0.0, "dt_ms": 0, "pressure": 0.5, "tilt_x": 0.0, "tilt_y": 0.0],
              ["dx": 100.0, "dy": 20.0, "dt_ms": 10, "pressure": 0.5, "tilt_x": 0.0, "tilt_y": 0.0],
            ],
          ],
        ],
        [
          "id": "m-pdf",
          "parent": NSNull(),
          "bounds": ["x": 320.0, "y": 80.0, "width": 220.0, "height": 290.0],
          "rotation_rad": 0.0,
          "z_order": "a000003",
          "kind": [
            "type": "media",
            "source": ["kind": "pdf_page", "blob": pdfSha, "page_index": 0],
            "is_locked": true,
          ],
        ],
        [
          "id": "w-snap",
          "parent": NSNull(),
          "bounds": ["x": 580.0, "y": 80.0, "width": 200.0, "height": 160.0],
          "rotation_rad": 0.0,
          "z_order": "a000004",
          "kind": [
            "type": "widget",
            "bundle_id": "test.widget",
            "state_json": "{}",
            "title": "Snapshot Widget",
            "snapshot_data_url": widgetSnapUrl,
          ],
        ],
      ],
      "agent_turn": NSNull(),
    ]
    let jsonData = try JSONSerialization.data(withJSONObject: cmd)
    let jsonStr = try XCTUnwrap(String(data: jsonData, encoding: .utf8))
    XCTAssertTrue(bridge.dispatchJson(jsonStr))

    let snap = bridge.prepareFrameSnapshot(viewportW: 1024, viewportH: 768, dpr: 2.0, isDark: false)
    var kinds: [Int] = []
    var opKindsAll: [Int] = []
    var imageOpSpans: [(start: Int, count: Int)] = []
    for opIdx in 0..<(snap.drawOps.count / 8) {
      let base = opIdx * 8
      let kind = Int(snap.drawOps[base].rounded())
      opKindsAll.append(kind)
      if kind == 1 || kind == 3 {
        kinds.append(kind)
      }
      if kind == 3 {
        let start = Int(snap.drawOps[base + 1].rounded())
        let count = Int(snap.drawOps[base + 2].rounded())
        imageOpSpans.append((start: start, count: count))
      }
    }
    XCTAssertEqual(kinds, [3, 1, 3, 3], "Expected m-img (3) -> ink-mid (1) -> m-pdf (3) -> w-snap (3)")
    XCTAssertEqual(opKindsAll, [3, 1, 3, 0, 3, 0, 2, 0, 2], "Expected widget surface rect (0), snapshot quad (3), then GPU header pills (0) + Slug text/icons (2)")
    XCTAssertEqual(imageOpSpans.map(\.start), [0, 1, 2])
    XCTAssertEqual(imageOpSpans.map(\.count), [1, 1, 1])

    XCTAssertEqual(snap.imageQuads.count, 3 * MetalImagePass.floatsPerQuad)
    let imgFlags = snap.imageQuads[10].bitPattern
    let pdfFlags = snap.imageQuads[MetalImagePass.floatsPerQuad + 10].bitPattern
    let widFlags = snap.imageQuads[2 * MetalImagePass.floatsPerQuad + 10].bitPattern
    XCTAssertEqual(imgFlags & 4, 0, "Unlocked image must not set IMAGE_FLAG_LOCKED")
    XCTAssertEqual(imgFlags & 8, 0, "Media image must not set IMAGE_FLAG_BORDER")
    XCTAssertEqual(pdfFlags & 4, 4, "Locked PDF must set IMAGE_FLAG_LOCKED")
    XCTAssertEqual(pdfFlags & 8, 8, "PDF page must set IMAGE_FLAG_BORDER")
    XCTAssertEqual(widFlags & 8, 8, "Widget snapshot must set IMAGE_FLAG_BORDER")

    let inspected = try XCTUnwrap(bridge.inspectViewport())
    let inspectedWidget = try XCTUnwrap(inspected.widgets.first)
    XCTAssertFalse(inspectedWidget.active)
    XCTAssertTrue(inspectedWidget.hasSnapshot)
    XCTAssertEqual(inspectedWidget.status, "snapshot")

    let assets = bridge.imageAssets(forEpoch: snap.imageAssetsEpoch)
    XCTAssertTrue(assets.contains { $0.kind == .widget_snapshot && $0.data_url == nil && ($0.data_url_hash ?? 0) != 0 && bridge.imageAssetDataUrl(forTextureId: $0.texture_id) == widgetSnapUrl })
  }

  func testToggleLockAndDrawInkOverLockedPdf() throws {
    let bridge = CanvasEngineBridge(boardId: "test-track-b-lock-ink", autoStartSync: false)
    defer { bridge.dispose() }

    let pdfSha = String(repeating: "d", count: 64)
    let created = bridge.createMedia(
      items: [
        CanvasMediaCreateItem(
          source: .pdfPage(blob: pdfSha, pageIndex: 0),
          width: 300,
          height: 400
        )
      ],
      screenPoint: CGPoint(x: 500, y: 380)
    )
    XCTAssertEqual(created.count, 1)
    XCTAssertEqual(bridge.inspectViewport()?.media.first?.isLocked, false)

    bridge.runAction(id: "arrange.toggle_lock", viewportW: 1024, viewportH: 768)
    XCTAssertEqual(bridge.inspectViewport()?.media.first?.isLocked, true)

    bridge.setToolMode(.ink)
    bridge.pointerDownUnified(x: 440, y: 360, tsMs: 100, pressure: 0.6)
    bridge.pointerMoveUnifiedBatch([500, 380, 116, 0.7, 560, 400, 132, 0.6])
    bridge.pointerUpUnified(x: 560, y: 400, tsMs: 148, pressure: 0.5)

    let snap = bridge.prepareFrameSnapshot(viewportW: 1024, viewportH: 768, dpr: 2.0, isDark: false)
    XCTAssertEqual(snap.nodeCount, 2)
    XCTAssertEqual(bridge.inspectViewport()?.media.first?.isLocked, true)

    var sawImage = false
    var sawInk = false
    for opIdx in 0..<(snap.drawOps.count / 8) {
      let kind = Int(snap.drawOps[opIdx * 8].rounded())
      if kind == 3 { sawImage = true }
      if kind == 1 { sawInk = true }
    }
    XCTAssertTrue(sawImage)
    XCTAssertTrue(sawInk)
  }

  func testMetalImagePassCorruptVsMissingAndOffscreenPrefetch() async throws {
    XCTAssertEqual(
      MetalImagePass.resolveQuadState(
        rawFlags: MetalImagePass.stateCorrupt | 8,
        texId: 0,
        resolvedState: nil
      ),
      MetalImagePass.stateCorrupt
    )
    XCTAssertEqual(
      MetalImagePass.resolveQuadState(
        rawFlags: MetalImagePass.stateLoading | 8,
        texId: 77,
        resolvedState: nil
      ),
      MetalImagePass.stateMissing
    )

    guard
      let device = MTLCreateSystemDefaultDevice(),
      let library = try? device.makeDefaultLibrary(bundle: Bundle(for: CanvasEngineBridge.self))
    else {
      throw XCTSkip("Metal device/library unavailable in simulator environment")
    }

    let cacheDir = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: cacheDir) }
    let cache = BlobCache(
      baseURLProvider: { "http://127.0.0.1:9" },
      cacheRootURL: cacheDir
    )

    let statusLog = StatusLog()
    let imagePass = try XCTUnwrap(
      MetalImagePass(
        device: device,
        library: library,
        pixelFormat: .bgra8Unorm,
        blobCache: cache,
        pdfRasterizer: .shared,
        onNeedsRedraw: {},
        onAssetStatusChange: { sha, page, status in
          statusLog.events.append((sha, page, status))
        }
      )
    )
    defer { imagePass.dispose() }

    // 1. Verify texId == 0 preserves stateCorrupt (3) while unknown non-zero texId maps to stateMissing (2).
    var corruptQuad = [Float](repeating: 0, count: MetalImagePass.floatsPerQuad)
    corruptQuad[2] = 100
    corruptQuad[3] = 100
    corruptQuad[10] = Float(bitPattern: MetalImagePass.stateCorrupt | 8)
    corruptQuad[11] = Float(bitPattern: 0)

    var missingQuad = [Float](repeating: 0, count: MetalImagePass.floatsPerQuad)
    missingQuad[2] = 100
    missingQuad[3] = 100
    missingQuad[10] = Float(bitPattern: MetalImagePass.stateLoading | 8)
    missingQuad[11] = Float(bitPattern: 99)

    imagePass.prepareRawQuadsForTesting(quads: corruptQuad + missingQuad, assets: [])
    let preparedFlags = imagePass.debugPreparedQuadFlags()
    XCTAssertEqual(preparedFlags.count, 2)
    XCTAssertEqual(preparedFlags[0] & MetalImagePass.stateMask, MetalImagePass.stateCorrupt)
    XCTAssertEqual(preparedFlags[1] & MetalImagePass.stateMask, MetalImagePass.stateMissing)

    // 2. Verify offscreen media prefetches even when quadCount == 0.
    let pdfData = makePdfData(pageCount: 2)
    let pdfSha = BlobCache.sha256Hex(pdfData)
    let seeded = await cache.putLocal(sha256: pdfSha, data: pdfData)
    XCTAssertTrue(seeded)

    let bridge = CanvasEngineBridge(boardId: "test-track-b-prefetch", autoStartSync: false)
    defer { bridge.dispose() }

    let offscreenIds = bridge.createMedia(
      items: [
        CanvasMediaCreateItem(
          source: .pdfPage(blob: pdfSha, pageIndex: 0),
          width: 300,
          height: 400
        )
      ],
      screenPoint: CGPoint(x: 400, y: 3200),
      selectCreated: false
    )
    XCTAssertEqual(offscreenIds.count, 1)

    let snap = bridge.prepareImagePass(imagePass, viewportW: 1024, viewportH: 768, dpr: 2.0, isDark: false)
    XCTAssertTrue(snap.imageQuads.isEmpty, "Offscreen media must emit zero quads")
    XCTAssertGreaterThan(snap.imageAssetsEpoch, 0, "Offscreen media must emit prefetch asset epoch")

    let deadline = Date().addingTimeInterval(4.0)
    while Date() < deadline && !imagePass.debugHasPdfTexture(sha256: pdfSha, pageIndex: 0) {
      try await Task.sleep(for: .milliseconds(50))
    }
    XCTAssertTrue(
      imagePass.debugHasPdfTexture(sha256: pdfSha, pageIndex: 0),
      "Expected offscreen PDF page 0 to prefetch and rasterize when quadCount == 0"
    )
    XCTAssertTrue(
      statusLog.events.contains { $0.sha256 == pdfSha && $0.pageIndex == 0 && $0.status == "loaded" },
      "Expected status callback to report loaded for prefetched offscreen PDF"
    )
  }

  // MARK: - ToolbarDockGeometry Inline Clearance Tests

  func testBottomDockFitsInlinePortraitVsLandscape() {
    XCTAssertFalse(
      ToolbarDockGeometry.bottomDockFitsInline(
        viewportWidth: 834,
        dockWidth: 431,
        leadingBarWidth: 120,
        trailingBarWidth: 212
      ),
      "Portrait 834pt must stack bottom utility row above centered 431pt dock"
    )
    XCTAssertTrue(
      ToolbarDockGeometry.bottomDockFitsInline(
        viewportWidth: 1194,
        dockWidth: 431,
        leadingBarWidth: 120,
        trailingBarWidth: 270
      ),
      "Landscape 1194pt must fit bottom utility row inline beside centered 431pt dock"
    )
    XCTAssertFalse(
      ToolbarDockGeometry.bottomDockFitsInline(
        viewportWidth: 1024,
        dockWidth: 431,
        leadingBarWidth: 120,
        trailingBarWidth: 270
      ),
      "Landscape 1024pt must stack when 270pt trailing cluster leaves < 215.5pt half-width"
    )
    XCTAssertFalse(
      ToolbarDockGeometry.bottomDockFitsInline(
        viewportWidth: 1194,
        dockWidth: 650,
        leadingBarWidth: 120,
        trailingBarWidth: 270
      ),
      "Wider review-mode dock on 1194pt landscape must stack when dock collides with side cluster"
    )
    XCTAssertEqual(
      ToolbarDockGeometry.topDockFitsInline(
        viewportWidth: 1194,
        dockWidth: 431,
        leadingBarWidth: 120,
        trailingBarWidth: 270
      ),
      ToolbarDockGeometry.bottomDockFitsInline(
        viewportWidth: 1194,
        dockWidth: 431,
        leadingBarWidth: 120,
        trailingBarWidth: 270
      )
    )
  }

  func testMediaImportPdfAndImageWorldSizingMatchWebParity() {
    let letter = MediaImportCoordinator.scaledPdfPageSize(widthPt: 612, heightPt: 792)
    XCTAssertEqual(letter.width, 459.0, accuracy: 0.01)
    XCTAssertEqual(letter.height, 594.0, accuracy: 0.01)

    let tinyPdf = MediaImportCoordinator.scaledPdfPageSize(widthPt: 100, heightPt: 200)
    XCTAssertEqual(tinyPdf.width, 160.0, accuracy: 0.01)
    XCTAssertEqual(tinyPdf.height, 320.0, accuracy: 0.01)

    let hugePdf = MediaImportCoordinator.scaledPdfPageSize(widthPt: 1200, heightPt: 600)
    XCTAssertEqual(hugePdf.width, 560.0, accuracy: 0.01)
    XCTAssertEqual(hugePdf.height, 280.0, accuracy: 0.01)

    let hugeImg = MediaImportCoordinator.scaledWorldImageSize(pxW: 1280, pxH: 640)
    XCTAssertEqual(hugeImg.width, 640.0, accuracy: 0.01)
    XCTAssertEqual(hugeImg.height, 320.0, accuracy: 0.01)

    let tinyImg = MediaImportCoordinator.scaledWorldImageSize(pxW: 12, pxH: 24)
    XCTAssertEqual(tinyImg.width, 24.0, accuracy: 0.01)
    XCTAssertEqual(tinyImg.height, 48.0, accuracy: 0.01)
  }

  func testBoundedWidgetSnapshotEncodingAndInsertWidgetAction() throws {
    // 1. Small clean UIImage encodes directly as PNG within 512 KB.
    let smallFormat = UIGraphicsImageRendererFormat()
    smallFormat.scale = 2.0
    let smallImg = UIGraphicsImageRenderer(size: CGSize(width: 120, height: 80), format: smallFormat).image { ctx in
      UIColor.systemIndigo.setFill()
      ctx.fill(CGRect(x: 0, y: 0, width: 120, height: 80))
    }
    let smallUrl = try XCTUnwrap(encodeBoundedWidgetSnapshotDataUrl(smallImg))
    XCTAssertTrue(smallUrl.hasPrefix("data:image/png;base64,"))
    XCTAssertLessThanOrEqual(smallUrl.utf8.count, 512 * 1024)

    // 2. Huge noisy 1800x1200 image whose PNG exceeds 512 KB gracefully compresses/downscales within budget.
    let w = 1800
    let h = 1200
    var pixels = [UInt8](repeating: 255, count: w * h * 4)
    var seed: UInt64 = 0x1234_5678_9abc_def0
    for i in stride(from: 0, to: pixels.count, by: 4) {
      seed = seed &* 6_364_136_223_846_793_005 &+ 1
      pixels[i] = UInt8((seed >> 32) & 0xff)
      pixels[i + 1] = UInt8((seed >> 40) & 0xff)
      pixels[i + 2] = UInt8((seed >> 48) & 0xff)
    }
    let colorSpace = CGColorSpaceCreateDeviceRGB()
    let bitmapInfo = CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue)
    let cgImg = try XCTUnwrap(
      pixels.withUnsafeMutableBytes { ptr in
        CGContext(
          data: ptr.baseAddress,
          width: w,
          height: h,
          bitsPerComponent: 8,
          bytesPerRow: w * 4,
          space: colorSpace,
          bitmapInfo: bitmapInfo.rawValue
        )?.makeImage()
      }
    )
    let hugeImg = UIImage(cgImage: cgImg, scale: 1.0, orientation: .up)
    let hugeUrl = try XCTUnwrap(encodeBoundedWidgetSnapshotDataUrl(hugeImg))
    XCTAssertTrue(
      hugeUrl.hasPrefix("data:image/jpeg;base64,") || hugeUrl.hasPrefix("data:image/png;base64,"),
      "Expected bounded raster data URL, got prefix \(hugeUrl.prefix(32))"
    )
    XCTAssertLessThanOrEqual(hugeUrl.utf8.count, 512 * 1024)

    // 3. Unified Rust insert.widget action creates a selected HTML widget on iPad too.
    let bridge = CanvasEngineBridge(boardId: "test-insert-widget", autoStartSync: false)
    defer { bridge.dispose() }
    let _ = bridge.runAction(id: "insert.widget", viewportW: 1024, viewportH: 768)
    bridge.refreshRenderedWidgets(viewportW: 1024, viewportH: 768)
    XCTAssertEqual(bridge.renderedWidgets.count, 1)
    XCTAssertTrue(bridge.renderedWidgets[0].is_selected)
  }

  func testMetalEdrSurfaceAndLinearImageTextureSelection() throws {
    let bridge = CanvasEngineBridge(boardId: "test-edr-surface", autoStartSync: false)
    defer { bridge.dispose() }
    let view = CanvasMTKView(bridge: bridge)
    CanvasSurfaceMode.hdr16.apply(to: view)
    XCTAssertEqual(view.colorPixelFormat, .rgba16Float)
    if let metalLayer = view.layer as? CAMetalLayer {
      XCTAssertEqual(metalLayer.colorspace?.name, CGColorSpace.extendedLinearSRGB)
      XCTAssertTrue(metalLayer.wantsExtendedDynamicRangeContent)
    }

    guard let device = MTLCreateSystemDefaultDevice(), let library = device.makeDefaultLibrary() else {
      throw XCTSkip("Metal unavailable in test environment")
    }
    let imagePass = try XCTUnwrap(MetalImagePass(device: device, library: library, pixelFormat: .rgba16Float, onNeedsRedraw: {}))
    defer { imagePass.dispose() }

    // 1. Plain 8-bit sRGB CGImage uploads as .bgra8Unorm_srgb for hardware linearization.
    let sdrCg = try XCTUnwrap(BlobCache.decodeOrientedCGImage(from: makePngData(width: 16, height: 16)))
    let sdrTex = try XCTUnwrap(imagePass.makeTexture(from: sdrCg))
    XCTAssertEqual(sdrTex.pixelFormat, .bgra8Unorm_srgb)
    XCTAssertEqual(imagePass.sourceHeadroom(for: sdrTex), 1.0, accuracy: 0.001)

    // 2. 16-bit extendedLinearSRGB HDR CGImage uploads as .rgba16Float and measures Display P3 peak headroom.
    let extSpace = try XCTUnwrap(CGColorSpace(name: CGColorSpace.extendedLinearSRGB))
    let hdrInfo =
      CGImageAlphaInfo.premultipliedLast.rawValue
      | CGBitmapInfo.floatComponents.rawValue
      | CGBitmapInfo.byteOrder16Little.rawValue
    var hdrPixels = [Float16](repeating: 0, count: 8 * 8 * 4)
    for i in stride(from: 0, to: hdrPixels.count, by: 4) {
      hdrPixels[i] = Float16(7.8)
      hdrPixels[i + 1] = Float16(1.8)
      hdrPixels[i + 2] = Float16(1.7)
      hdrPixels[i + 3] = Float16(1.0)
    }
    let hdrCg: CGImage = try XCTUnwrap(
      hdrPixels.withUnsafeMutableBytes { ptr in
        CGContext(
          data: ptr.baseAddress,
          width: 8,
          height: 8,
          bitsPerComponent: 16,
          bytesPerRow: 8 * 8,
          space: extSpace,
          bitmapInfo: hdrInfo
        )?.makeImage()
      }
    )
    XCTAssertTrue(BlobCache.isWideOrHdr(hdrCg))
    let hdrTex = try XCTUnwrap(imagePass.makeTexture(from: hdrCg))
    XCTAssertEqual(hdrTex.pixelFormat, .rgba16Float)
    XCTAssertGreaterThan(imagePass.sourceHeadroom(for: hdrTex), 6.0)
  }
}
