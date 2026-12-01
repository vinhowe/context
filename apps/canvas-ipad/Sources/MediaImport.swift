import Foundation
import ImageIO
import Observation
import PhotosUI
import SwiftUI
import UIKit
import UniformTypeIdentifiers

struct PdfRangePrompt: Identifiable, Sendable {
  let id = UUID()
  let sha256: String
  let inspection: PdfInspection
  let screenPoint: CGPoint?
  let fileName: String
}

/// Coordinates iPad media import from PhotosPicker, Files, and CanvasMTKView Drag & Drop.
@MainActor
@Observable
final class MediaImportCoordinator {
  static let maxPdfAutoPages = 10
  nonisolated static let pdfPtToWorld = 0.75
  nonisolated static let pdfMinWidthWorld = 160.0
  nonisolated static let pdfMaxWidthWorld = 560.0
  nonisolated static let pdfMinHeightWorld = 24.0
  static let pdfPageGapWorld = 24.0
  nonisolated static let maxDefaultImageEdgeWorld = 640.0
  nonisolated static let minDefaultImageEdgeWorld = 24.0

  let blobCache: BlobCache
  @ObservationIgnored weak var bridge: CanvasEngineBridge?
  @ObservationIgnored var lastViewportSize: CGSize = CGSize(width: 1024, height: 768)

  var isPhotosPickerPresented = false
  var isFileImporterPresented = false
  var selectedPhotoItems: [PhotosPickerItem] = []
  var pdfRangePrompt: PdfRangePrompt? = nil {
    didSet {
      if oldValue != nil && pdfRangePrompt == nil && !pdfRangeQueue.isEmpty {
        scheduleNextPdfRangePrompt()
      }
    }
  }
  private(set) var pdfRangeQueue: [PdfRangePrompt] = []
  var importErrorMessage: String? = nil
  var isImporting = false

  @ObservationIgnored private var errorDismissTask: Task<Void, Never>?
  @ObservationIgnored private var nextPdfRangePromptTask: Task<Void, Never>?

  init(blobCache: BlobCache = .shared, bridge: CanvasEngineBridge? = nil) {
    self.blobCache = blobCache
    self.bridge = bridge
  }

  func dismissError() {
    errorDismissTask?.cancel()
    errorDismissTask = nil
    importErrorMessage = nil
  }

  func handlePickedPhotos(
    _ items: [PhotosPickerItem],
    viewportSize: CGSize,
    review: ReviewStore? = nil
  ) {
    guard !items.isEmpty else { return }
    selectedPhotoItems = []
    lastViewportSize = viewportSize
    Task { @MainActor [weak self] in
      guard let self else { return }
      self.isImporting = true
      defer { self.isImporting = false }
      for item in items {
        do {
          guard let rawData = try await item.loadTransferable(type: Data.self) else {
            self.showError(
              id: "media.import_unsupported",
              fallback: "Unsupported file type. Choose PNG, JPEG, WebP, or PDF.",
              review: review
            )
            continue
          }
          await self.importMediaData(
            rawData,
            fileName: nil,
            screenPoint: nil,
            review: review
          )
        } catch {
          self.showError(
            id: "media.import_failed",
            fallback: "Could not import media. Please try again.",
            review: review
          )
        }
      }
    }
  }

  func handleFileImport(
    _ result: Result<[URL], Error>,
    viewportSize: CGSize,
    review: ReviewStore? = nil
  ) {
    lastViewportSize = viewportSize
    switch result {
    case .failure:
      showError(
        id: "media.import_failed",
        fallback: "Could not import media. Please try again.",
        review: review
      )
    case .success(let urls):
      guard !urls.isEmpty else { return }
      Task { @MainActor [weak self] in
        guard let self else { return }
        self.isImporting = true
        defer { self.isImporting = false }
        for url in urls {
          let didAccess = url.startAccessingSecurityScopedResource()
          defer {
            if didAccess { url.stopAccessingSecurityScopedResource() }
          }
          do {
            let data = try Data(contentsOf: url)
            await self.importMediaData(
              data,
              fileName: url.lastPathComponent,
              screenPoint: nil,
              review: review
            )
          } catch {
            self.showError(
              id: "media.import_failed",
              fallback: "Could not import media. Please try again.",
              review: review
            )
          }
        }
      }
    }
  }

  func handleDrop(
    providers: [NSItemProvider],
    screenPoint: CGPoint,
    viewportSize: CGSize,
    review: ReviewStore? = nil
  ) {
    guard !providers.isEmpty else { return }
    lastViewportSize = viewportSize
    Task { @MainActor [weak self] in
      guard let self else { return }
      self.isImporting = true
      defer { self.isImporting = false }
      for (idx, provider) in providers.enumerated() {
        let typeId: String
        if provider.hasItemConformingToTypeIdentifier(UTType.pdf.identifier) {
          typeId = UTType.pdf.identifier
        } else if provider.hasItemConformingToTypeIdentifier(UTType.image.identifier) {
          typeId = UTType.image.identifier
        } else {
          self.showError(
            id: "media.import_unsupported",
            fallback: "Unsupported file type. Choose PNG, JPEG, WebP, or PDF.",
            review: review
          )
          continue
        }
        do {
          let data = try await self.loadData(from: provider, typeIdentifier: typeId)
          let offsetPt = CGPoint(
            x: screenPoint.x + CGFloat(idx) * 24.0,
            y: screenPoint.y + CGFloat(idx) * 24.0
          )
          await self.importMediaData(
            data,
            fileName: provider.suggestedName,
            screenPoint: offsetPt,
            review: review
          )
        } catch {
          self.showError(
            id: "media.import_failed",
            fallback: "Could not import media. Please try again.",
            review: review
          )
        }
      }
    }
  }

  func enqueuePdfRangePrompt(_ prompt: PdfRangePrompt) {
    if pdfRangePrompt == nil && pdfRangeQueue.isEmpty && nextPdfRangePromptTask == nil {
      pdfRangePrompt = prompt
    } else {
      pdfRangeQueue.append(prompt)
      if pdfRangePrompt == nil {
        scheduleNextPdfRangePrompt()
      }
    }
  }

  private func scheduleNextPdfRangePrompt() {
    guard nextPdfRangePromptTask == nil else { return }
    nextPdfRangePromptTask = Task { @MainActor [weak self] in
      try? await Task.sleep(for: .milliseconds(350))
      guard let self, !Task.isCancelled else { return }
      self.nextPdfRangePromptTask = nil
      if self.pdfRangePrompt == nil, !self.pdfRangeQueue.isEmpty {
        self.pdfRangePrompt = self.pdfRangeQueue.removeFirst()
      }
    }
  }

  func confirmPdfRange(prompt: PdfRangePrompt, pageIndices: [Int], review: ReviewStore? = nil) {
    pdfRangePrompt = nil
    guard !pageIndices.isEmpty else { return }
    let created = createPdfPages(
      sha256: prompt.sha256,
      inspection: prompt.inspection,
      pageIndices: pageIndices,
      screenPoint: prompt.screenPoint
    )
    if created.isEmpty {
      showError(
        id: "media.import_failed",
        fallback: "Could not import media. Please try again.",
        review: review
      )
    }
  }

  // MARK: - Core Import Pipeline

  private func importMediaData(
    _ rawData: Data,
    fileName: String?,
    screenPoint: CGPoint?,
    review: ReviewStore?
  ) async {
    guard !rawData.isEmpty else {
      showError(
        id: "media.import_unsupported",
        fallback: "Unsupported file type. Choose PNG, JPEG, WebP, or PDF.",
        review: review
      )
      return
    }

    if BlobCache.detectMediaMime(rawData) == "application/pdf" {
      await importPdfData(
        rawData,
        fileName: fileName,
        screenPoint: screenPoint,
        review: review
      )
      return
    }

    guard let normalized = normalizeImageData(rawData, review: review) else {
      return
    }

    do {
      let uploaded = try await blobCache.uploadAndSeed(normalized.data)
      let scaled = Self.scaledWorldImageSize(
        pxW: normalized.width,
        pxH: normalized.height
      )
      let item = CanvasMediaCreateItem(
        source: .image(blob: uploaded.sha256, mime: uploaded.mime),
        width: scaled.width,
        height: scaled.height,
        is_locked: false
      )
      let created = bridge?.createMedia(
        items: [item],
        screenPoint: screenPoint ?? defaultCenterScreenPoint(),
        gap: Self.pdfPageGapWorld,
        selectCreated: true
      ) ?? []
      if created.isEmpty {
        showError(
          id: "media.import_failed",
          fallback: "Could not import media. Please try again.",
          review: review
        )
      }
    } catch BlobCacheError.tooLarge {
      showError(
        id: "media.import_too_large",
        fallback: "File exceeds the 25 MB upload limit.",
        review: review
      )
    } catch BlobCacheError.unsupportedFormat {
      showError(
        id: "media.import_unsupported",
        fallback: "Unsupported file type. Choose PNG, JPEG, WebP, or PDF.",
        review: review
      )
    } catch {
      showError(
        id: "media.import_failed",
        fallback: "Could not import media. Please try again.",
        review: review
      )
    }
  }

  private func importPdfData(
    _ data: Data,
    fileName: String?,
    screenPoint: CGPoint?,
    review: ReviewStore?
  ) async {
    guard data.count <= BlobCache.maxBlobBytes else {
      showError(
        id: "media.import_too_large",
        fallback: "File exceeds the 25 MB upload limit.",
        review: review
      )
      return
    }
    guard let inspection = PdfRasterizer.inspectPdf(data: data) else {
      showError(
        id: "media.import_unsupported",
        fallback: "Unsupported file type. Choose PNG, JPEG, WebP, or PDF.",
        review: review
      )
      return
    }

    do {
      let uploaded = try await blobCache.uploadAndSeed(data)
      if inspection.pageCount <= Self.maxPdfAutoPages {
        let allPages = Array(0..<inspection.pageCount)
        let created = createPdfPages(
          sha256: uploaded.sha256,
          inspection: inspection,
          pageIndices: allPages,
          screenPoint: screenPoint
        )
        if created.isEmpty {
          showError(
            id: "media.import_failed",
            fallback: "Could not import media. Please try again.",
            review: review
          )
        }
      } else {
        enqueuePdfRangePrompt(
          PdfRangePrompt(
            sha256: uploaded.sha256,
            inspection: inspection,
            screenPoint: screenPoint,
            fileName: fileName ?? "Document.pdf"
          )
        )
      }
    } catch BlobCacheError.tooLarge {
      showError(
        id: "media.import_too_large",
        fallback: "File exceeds the 25 MB upload limit.",
        review: review
      )
    } catch {
      showError(
        id: "media.import_failed",
        fallback: "Could not import media. Please try again.",
        review: review
      )
    }
  }

  private func createPdfPages(
    sha256: String,
    inspection: PdfInspection,
    pageIndices: [Int],
    screenPoint: CGPoint?
  ) -> [String] {
    var items: [CanvasMediaCreateItem] = []
    items.reserveCapacity(pageIndices.count)
    for pageIdx in pageIndices {
      guard pageIdx >= 0, pageIdx < inspection.pages.count else { continue }
      let metrics = inspection.pages[pageIdx]
      let size = Self.scaledPdfPageSize(widthPt: metrics.widthPt, heightPt: metrics.heightPt)
      items.append(
        CanvasMediaCreateItem(
          source: .pdfPage(blob: sha256, pageIndex: UInt32(pageIdx)),
          width: size.width,
          height: size.height,
          is_locked: false
        )
      )
    }
    guard !items.isEmpty else { return [] }
    return bridge?.createMedia(
      items: items,
      screenPoint: screenPoint ?? defaultCenterScreenPoint(),
      gap: Self.pdfPageGapWorld,
      selectCreated: true
    ) ?? []
  }

  private func defaultCenterScreenPoint() -> CGPoint {
    let w = lastViewportSize.width > 0 ? lastViewportSize.width : 1024
    let h = lastViewportSize.height > 0 ? lastViewportSize.height : 768
    return CGPoint(x: w * 0.5, y: h * 0.5)
  }

  private nonisolated static func transcodeJpegPreservingGainMap(
    from rawData: Data,
    quality: Double
  ) -> Data? {
    guard let src = CGImageSourceCreateWithData(rawData as CFData, nil),
      let out = CFDataCreateMutable(nil, 0),
      let dest = CGImageDestinationCreateWithData(out, UTType.jpeg.identifier as CFString, 1, nil)
    else {
      return nil
    }
    let options: [CFString: Any] = [
      kCGImageDestinationLossyCompressionQuality: quality,
      kCGImageDestinationPreserveGainMap: true,
    ]
    CGImageDestinationAddImageFromSource(dest, src, 0, options as CFDictionary)
    guard CGImageDestinationFinalize(dest) else { return nil }
    let data = out as Data
    return data.count <= BlobCache.maxBlobBytes ? data : nil
  }

  private nonisolated static func transcodePngPreservingColor(_ cg: CGImage) -> Data? {
    guard let out = CFDataCreateMutable(nil, 0),
      let dest = CGImageDestinationCreateWithData(out, UTType.png.identifier as CFString, 1, nil)
    else {
      return nil
    }
    CGImageDestinationAddImage(dest, cg, nil)
    guard CGImageDestinationFinalize(dest) else { return nil }
    let data = out as Data
    return data.count <= BlobCache.maxBlobBytes ? data : nil
  }

  private func normalizeImageData(
    _ rawData: Data,
    review: ReviewStore?
  ) -> (data: Data, width: Double, height: Double)? {
    if let mime = BlobCache.detectMediaMime(rawData),
      mime == "image/png" || mime == "image/jpeg" || mime == "image/webp" || mime == "image/avif"
    {
      guard rawData.count <= BlobCache.maxBlobBytes else {
        showError(
          id: "media.import_too_large",
          fallback: "File exceeds the 25 MB upload limit.",
          review: review
        )
        return nil
      }
      guard let cg = BlobCache.decodeOrientedCGImage(from: rawData) else {
        showError(
          id: "media.import_unsupported",
          fallback: "Unsupported file type. Choose PNG, JPEG, WebP, AVIF, or PDF.",
          review: review
        )
        return nil
      }
      return (rawData, Double(cg.width), Double(cg.height))
    }

    guard let cg = BlobCache.decodeOrientedCGImage(from: rawData) else {
      showError(
        id: "media.import_unsupported",
        fallback: "Unsupported file type. Choose PNG, JPEG, WebP, AVIF, or PDF.",
        review: review
      )
      return nil
    }
    let uiImage = UIImage(cgImage: cg)
    let encodedData: Data?
    if Self.hasAlphaChannel(cg), let png = Self.transcodePngPreservingColor(cg) {
      encodedData = png
    } else if Self.hasAlphaChannel(cg), let png = uiImage.pngData(), png.count <= BlobCache.maxBlobBytes {
      encodedData = png
    } else if let hdrJpgHi = Self.transcodeJpegPreservingGainMap(from: rawData, quality: 0.90) {
      encodedData = hdrJpgHi
    } else if let hdrJpgLo = Self.transcodeJpegPreservingGainMap(from: rawData, quality: 0.72) {
      encodedData = hdrJpgLo
    } else if let jpgHi = uiImage.jpegData(compressionQuality: 0.90),
      jpgHi.count <= BlobCache.maxBlobBytes
    {
      encodedData = jpgHi
    } else if let jpgLo = uiImage.jpegData(compressionQuality: 0.72),
      jpgLo.count <= BlobCache.maxBlobBytes
    {
      encodedData = jpgLo
    } else {
      showError(
        id: "media.import_too_large",
        fallback: "File exceeds the 25 MB upload limit.",
        review: review
      )
      return nil
    }

    guard let finalData = encodedData, BlobCache.detectMediaMime(finalData) != nil else {
      showError(
        id: "media.import_failed",
        fallback: "Could not import media. Please try again.",
        review: review
      )
      return nil
    }
    return (finalData, Double(cg.width), Double(cg.height))
  }

  private func loadData(from provider: NSItemProvider, typeIdentifier: String) async throws -> Data {
    try await withCheckedThrowingContinuation { cont in
      _ = provider.loadDataRepresentation(forTypeIdentifier: typeIdentifier) { data, error in
        if let error {
          cont.resume(throwing: error)
        } else if let data {
          cont.resume(returning: data)
        } else {
          cont.resume(throwing: BlobCacheError.unsupportedFormat)
        }
      }
    }
  }

  private func showError(id: String, fallback: String, review: ReviewStore?) {
    let message = review?.text(id: id, fallback: fallback) ?? fallback
    importErrorMessage = message
    errorDismissTask?.cancel()
    errorDismissTask = Task { @MainActor [weak self] in
      try? await Task.sleep(for: .seconds(5))
      guard !Task.isCancelled else { return }
      if self?.importErrorMessage == message {
        self?.importErrorMessage = nil
      }
    }
  }

  nonisolated static func scaledPdfPageSize(widthPt: Double, heightPt: Double) -> CGSize {
    let valid = widthPt.isFinite && widthPt > 0 && heightPt.isFinite && heightPt > 0
    let safeW = valid ? widthPt : 612.0
    let safeH = valid ? heightPt : 792.0
    let width = min(pdfMaxWidthWorld, max(pdfMinWidthWorld, safeW * pdfPtToWorld))
    let height = max(pdfMinHeightWorld, width * (safeH / safeW))
    return CGSize(width: width, height: height)
  }

  nonisolated static func scaledWorldImageSize(pxW: Double, pxH: Double) -> CGSize {
    guard pxW.isFinite && pxH.isFinite && pxW > 0 && pxH > 0 else {
      return CGSize(width: 320.0, height: 240.0)
    }
    var width = pxW
    var height = pxH
    let maxSide = max(width, height)
    if maxSide > maxDefaultImageEdgeWorld {
      let scale = maxDefaultImageEdgeWorld / maxSide
      width *= scale
      height *= scale
    }
    let minSide = min(width, height)
    if minSide < minDefaultImageEdgeWorld {
      let scale = minDefaultImageEdgeWorld / minSide
      width = min(maxDefaultImageEdgeWorld, width * scale)
      height = min(maxDefaultImageEdgeWorld, height * scale)
    }
    return CGSize(width: width, height: height)
  }

  nonisolated static func hasAlphaChannel(_ image: CGImage) -> Bool {
    switch image.alphaInfo {
    case .first, .last, .premultipliedFirst, .premultipliedLast, .alphaOnly:
      return true
    default:
      return false
    }
  }

  nonisolated static func parsePdfPageRange(_ raw: String, maxPage: Int) -> [Int]? {
    guard maxPage >= 1 else { return nil }
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return nil }

    var seen = Set<Int>()
    var ordered: [Int] = []
    let tokens = trimmed.split(separator: ",", omittingEmptySubsequences: false)
    for token in tokens {
      let part = token.trimmingCharacters(in: .whitespacesAndNewlines)
      guard !part.isEmpty else { return nil }
      if part.contains("-") {
        let bounds = part.split(separator: "-", omittingEmptySubsequences: false)
        guard bounds.count == 2,
          let start = Int(bounds[0].trimmingCharacters(in: .whitespaces)),
          let end = Int(bounds[1].trimmingCharacters(in: .whitespaces)),
          start >= 1, end >= start, end <= maxPage
        else {
          return nil
        }
        for pageOneBased in start...end {
          let zeroBased = pageOneBased - 1
          if seen.insert(zeroBased).inserted {
            ordered.append(zeroBased)
          }
        }
      } else {
        guard let single = Int(part), single >= 1, single <= maxPage else {
          return nil
        }
        let zeroBased = single - 1
        if seen.insert(zeroBased).inserted {
          ordered.append(zeroBased)
        }
      }
    }
    return ordered.isEmpty ? nil : ordered
  }
}

/// HIG-compliant page-range prompt sheet when importing PDFs with > 10 pages.
struct PdfRangePromptSheet: View {
  @Environment(\.dismiss) private var dismiss
  @Environment(ReviewStore.self) private var review: ReviewStore?

  let prompt: PdfRangePrompt
  let onConfirm: ([Int]) -> Void

  @State private var importAllPages = false
  @State private var rangeText: String = "1-10"

  private var pageCount: Int {
    prompt.inspection.pageCount
  }

  private var resolvedPages: [Int]? {
    if importAllPages {
      return Array(0..<pageCount)
    }
    return MediaImportCoordinator.parsePdfPageRange(rangeText, maxPage: pageCount)
  }

  var body: some View {
    NavigationStack {
      Form {
        Section {
          Text(prompt.fileName)
            .font(.headline)
          CopyText(
            id: "media.pdf_range_body",
            fallback: "This PDF has {count} pages. Choose a page range to import.",
            params: ["count": "\(pageCount)"],
            textStyle: .subheadline
          )
          .foregroundStyle(.secondary)
        }

        Section {
          Toggle(
            "All pages (1-\(pageCount))",
            isOn: $importAllPages
          )

          if !importAllPages {
            VStack(alignment: .leading, spacing: 6) {
              CopyText(
                id: "media.pdf_range_label",
                fallback: "Page range",
                textStyle: .subheadline,
                bold: true
              )
              TextField(
                review?.text(
                  id: "media.pdf_range_placeholder",
                  fallback: "e.g. 1-10 or 1-5, 8"
                ) ?? "e.g. 1-10 or 1-5, 8",
                text: $rangeText
              )
              .textInputAutocapitalization(.never)
              .autocorrectionDisabled()
              .keyboardType(.numbersAndPunctuation)
              .accessibilityIdentifier("media-pdf-range-input")
            }

            if resolvedPages == nil {
              CopyText(
                id: "media.pdf_range_invalid",
                fallback: "Enter a valid page range between 1 and {count}",
                params: ["count": "\(pageCount)"],
                textStyle: .footnote
              )
              .foregroundStyle(.red)
            }
          }
        }
      }
      .navigationTitle(
        review?.text(id: "media.pdf_range_title", fallback: "Select PDF pages")
          ?? "Select PDF pages"
      )
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button {
            dismiss()
          } label: {
            CopyText(id: "media.pdf_range_cancel", fallback: "Cancel")
          }
        }
        ToolbarItem(placement: .confirmationAction) {
          Button {
            if let pages = resolvedPages {
              onConfirm(pages)
            }
          } label: {
            CopyText(id: "media.pdf_range_confirm", fallback: "Import", bold: true)
          }
          .disabled(resolvedPages == nil)
          .accessibilityIdentifier("media-pdf-range-confirm")
        }
      }
    }
    .presentationDetents([.medium])
  }
}
