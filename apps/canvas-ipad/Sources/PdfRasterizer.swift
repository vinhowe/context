import CoreGraphics
import Foundation
import PDFKit

struct PdfPageMetrics: Sendable, Equatable {
  let widthPt: Double
  let heightPt: Double
}

struct PdfInspection: Sendable, Equatable {
  let pageCount: Int
  let pages: [PdfPageMetrics]
}

enum PdfRasterStatus: Sendable, Equatable {
  case missing
  case corrupt
}

/// Strictly serial worker owning non-`Sendable` `PDFDocument` LRU cache (max 8 documents).
private final class PdfWorkerQueue: @unchecked Sendable {
  private static let maxCachedDocs = 8
  private let queue = DispatchQueue(label: "dev.vin.canvas.pdf-rasterizer", qos: .userInitiated)
  private var docCache: [String: PDFDocument] = [:]
  private var lruOrder: [String] = []

  func rasterize(
    sha256: String,
    data: Data,
    pageIndex: Int,
    pxW: Int,
    pxH: Int
  ) async -> CGImage? {
    await withCheckedContinuation { cont in
      queue.async { [self] in
        let image = self.rasterizeOnQueue(
          sha256: sha256,
          data: data,
          pageIndex: pageIndex,
          pxW: pxW,
          pxH: pxH
        )
        cont.resume(returning: image)
      }
    }
  }

  func rasterizeSync(
    sha256: String,
    data: Data,
    pageIndex: Int,
    pxW: Int,
    pxH: Int
  ) -> CGImage? {
    queue.sync {
      rasterizeOnQueue(
        sha256: sha256,
        data: data,
        pageIndex: pageIndex,
        pxW: pxW,
        pxH: pxH
      )
    }
  }

  func evictAll() {
    queue.async { [self] in
      self.docCache.removeAll()
      self.lruOrder.removeAll()
    }
  }

  private func document(for sha256: String, data: Data) -> PDFDocument? {
    dispatchPrecondition(condition: .onQueue(queue))
    if let cached = docCache[sha256] {
      lruOrder.removeAll { $0 == sha256 }
      lruOrder.append(sha256)
      return cached
    }
    guard let doc = PDFDocument(data: data) else {
      return nil
    }
    docCache[sha256] = doc
    lruOrder.append(sha256)
    while lruOrder.count > Self.maxCachedDocs {
      let oldest = lruOrder.removeFirst()
      docCache.removeValue(forKey: oldest)
    }
    return doc
  }

  private func rasterizeOnQueue(
    sha256: String,
    data: Data,
    pageIndex: Int,
    pxW: Int,
    pxH: Int
  ) -> CGImage? {
    dispatchPrecondition(condition: .onQueue(queue))
    guard pxW >= 1, pxH >= 1, pageIndex >= 0 else { return nil }
    guard let doc = document(for: sha256, data: data),
      pageIndex < doc.pageCount,
      let page = doc.page(at: pageIndex)
    else {
      return nil
    }

    let mediaBox = page.bounds(for: .mediaBox)
    let rot = abs(page.rotation) % 180
    let pageW = max(1.0, rot == 90 ? Double(mediaBox.height) : Double(mediaBox.width))
    let pageH = max(1.0, rot == 90 ? Double(mediaBox.width) : Double(mediaBox.height))

    let colorSpace = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
    let bitmapInfo = CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue
    guard
      let ctx = CGContext(
        data: nil,
        width: pxW,
        height: pxH,
        bitsPerComponent: 8,
        bytesPerRow: pxW * 4,
        space: colorSpace,
        bitmapInfo: bitmapInfo
      )
    else {
      return nil
    }

    ctx.setFillColor(red: 1.0, green: 1.0, blue: 1.0, alpha: 1.0)
    ctx.fill(CGRect(x: 0, y: 0, width: pxW, height: pxH))
    ctx.interpolationQuality = .high

    // Identity CTM: Quartz CGBitmapContext maps (0, pxH) to row 0 (top-left of MTLTexture).
    ctx.saveGState()
    ctx.scaleBy(x: CGFloat(pxW) / CGFloat(pageW), y: CGFloat(pxH) / CGFloat(pageH))
    page.draw(with: .mediaBox, to: ctx)
    ctx.restoreGState()

    return ctx.makeImage()
  }
}

/// Non-blocking debounced `PDFKit` page rasterizer with resolution buckets up to 4096 px.
@MainActor
final class PdfRasterizer {
  static let shared = PdfRasterizer()
  nonisolated static let maxEdgePx = 4096
  nonisolated static let resolutionBuckets = [256, 512, 1024, 2048, 4096]
  private static let zoomDebounceNs: UInt64 = 150_000_000

  private let worker = PdfWorkerQueue()
  private var pendingTasks: [String: (bucket: Int, task: Task<Void, Never>)] = [:]

  nonisolated static func inspectPdf(data: Data) -> PdfInspection? {
    guard let doc = PDFDocument(data: data), doc.pageCount > 0 else {
      return nil
    }
    var pages: [PdfPageMetrics] = []
    pages.reserveCapacity(doc.pageCount)
    for idx in 0..<doc.pageCount {
      guard let page = doc.page(at: idx) else { continue }
      let box = page.bounds(for: .mediaBox)
      let rot = abs(page.rotation) % 180
      let w = rot == 90 ? Double(box.height) : Double(box.width)
      let h = rot == 90 ? Double(box.width) : Double(box.height)
      pages.append(PdfPageMetrics(widthPt: max(1.0, w), heightPt: max(1.0, h)))
    }
    guard !pages.isEmpty else { return nil }
    return PdfInspection(pageCount: pages.count, pages: pages)
  }

  nonisolated static func bucketedTargetSize(
    worldWidth: Double,
    worldHeight: Double,
    targetPxW: UInt32,
    targetPxH: UInt32
  ) -> (edgeBucket: Int, pxW: Int, pxH: Int) {
    let safeW = max(1.0, worldWidth.isFinite ? worldWidth : 1.0)
    let safeH = max(1.0, worldHeight.isFinite ? worldHeight : 1.0)
    let reqMax = max(1, min(maxEdgePx, max(Int(targetPxW), Int(targetPxH))))
    let bucket = resolutionBuckets.first(where: { $0 >= reqMax }) ?? maxEdgePx
    if safeW >= safeH {
      let pxW = bucket
      let pxH = max(1, Int((Double(bucket) * (safeH / safeW)).rounded()))
      return (bucket, pxW, min(bucket, pxH))
    } else {
      let pxH = bucket
      let pxW = max(1, Int((Double(bucket) * (safeW / safeH)).rounded()))
      return (bucket, min(bucket, pxW), pxH)
    }
  }

  func requestPageCGImage(
    sha256 rawSha: String,
    pageIndex: Int,
    worldWidth: Double,
    worldHeight: Double,
    targetPxW: UInt32,
    targetPxH: UInt32,
    hasPriorTexture: Bool,
    blobCache: BlobCache = .shared,
    onReady: @escaping @MainActor (Int, CGImage) -> Void,
    onStatus: @escaping @MainActor (PdfRasterStatus) -> Void
  ) {
    let sha = rawSha.lowercased()
    let (bucket, pxW, pxH) = Self.bucketedTargetSize(
      worldWidth: worldWidth,
      worldHeight: worldHeight,
      targetPxW: targetPxW,
      targetPxH: targetPxH
    )
    let key = "\(sha):\(pageIndex)"
    if let existing = pendingTasks[key], existing.bucket == bucket {
      return
    }
    pendingTasks[key]?.task.cancel()

    let workerRef = worker
    let delayNs = hasPriorTexture ? Self.zoomDebounceNs : 0
    let task = Task { @MainActor [weak self] in
      if delayNs > 0 {
        try? await Task.sleep(nanoseconds: delayNs)
      }
      guard !Task.isCancelled else { return }

      let fetchResult = await blobCache.fetch(sha256: sha)
      guard !Task.isCancelled else { return }

      switch fetchResult {
      case .missing:
        self?.pendingTasks.removeValue(forKey: key)
        onStatus(.missing)
      case .corrupt:
        self?.pendingTasks.removeValue(forKey: key)
        onStatus(.corrupt)
      case .loaded(let data, let mime):
        guard mime == "application/pdf" else {
          self?.pendingTasks.removeValue(forKey: key)
          onStatus(.corrupt)
          return
        }
        let cg = await workerRef.rasterize(
          sha256: sha,
          data: data,
          pageIndex: pageIndex,
          pxW: pxW,
          pxH: pxH
        )
        guard !Task.isCancelled else { return }
        self?.pendingTasks.removeValue(forKey: key)
        if let cg {
          onReady(bucket, cg)
        } else {
          onStatus(.corrupt)
        }
      }
    }
    pendingTasks[key] = (bucket: bucket, task: task)
  }

  nonisolated func rasterizeSyncForTesting(
    sha256: String,
    data: Data,
    pageIndex: Int,
    pxW: Int,
    pxH: Int
  ) -> CGImage? {
    worker.rasterizeSync(
      sha256: sha256.lowercased(),
      data: data,
      pageIndex: pageIndex,
      pxW: pxW,
      pxH: pxH
    )
  }

  func cancelPending(sha256 rawSha: String, pageIndex: Int) {
    let key = "\(rawSha.lowercased()):\(pageIndex)"
    pendingTasks.removeValue(forKey: key)?.task.cancel()
  }

  func cancelAll() {
    for entry in pendingTasks.values {
      entry.task.cancel()
    }
    pendingTasks.removeAll()
    worker.evictAll()
  }
}
