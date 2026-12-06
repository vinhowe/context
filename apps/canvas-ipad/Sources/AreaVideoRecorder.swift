import AVFoundation
import AVKit
import Foundation
import Observation
import SwiftUI
import UIKit

/// Records a cropped live region of the foreground `UIWindow` into an H.264 `.mp4`
/// without invoking ReplayKit or any system picker.
@MainActor
@Observable
final class AreaVideoRecorder {
  static let maxDurationSeconds: Int = 25

  private(set) var isRecording: Bool = false
  private(set) var recordingRect: CGRect = .zero
  private(set) var elapsedSeconds: Int = 0
  var errorMessage: String?

  @ObservationIgnored private var displayLink: CADisplayLink?
  @ObservationIgnored private var writer: AVAssetWriter?
  @ObservationIgnored private var writerInput: AVAssetWriterInput?
  @ObservationIgnored private var adaptor: AVAssetWriterInputPixelBufferAdaptor?
  @ObservationIgnored private var outputURL: URL?
  @ObservationIgnored private var targetWindow: UIWindow?
  @ObservationIgnored private var pixelSize: CGSize = .zero
  @ObservationIgnored private var startedAt: CFTimeInterval = 0
  @ObservationIgnored private var lastFrameAt: CFTimeInterval = 0
  @ObservationIgnored private var onFinished: ((AreaVideoResult?) -> Void)?
  @ObservationIgnored private var isStopping: Bool = false

  private static let maxEdgePx: CGFloat = 960
  private static let targetInterval: CFTimeInterval = 1.0 / 20.0

  func start(rect: CGRect, onFinished: @escaping (AreaVideoResult?) -> Void) {
    cancel()
    errorMessage = nil

    guard let window = Self.activeKeyWindow() else {
      errorMessage = "Could not access active canvas window"
      return
    }
    let clamped = rect.intersection(window.bounds)
    guard clamped.width >= 24, clamped.height >= 24 else {
      errorMessage = "Select a larger area to record"
      return
    }

    let size = Self.computeOutputSize(for: clamped, screenScale: window.screen.scale)
    let url = FileManager.default.temporaryDirectory
      .appendingPathComponent("context-area-\(UUID().uuidString).mp4")

    do {
      let assetWriter = try AVAssetWriter(outputURL: url, fileType: .mp4)
      let settings: [String: Any] = [
        AVVideoCodecKey: AVVideoCodecType.h264,
        AVVideoWidthKey: Int(size.width),
        AVVideoHeightKey: Int(size.height),
        AVVideoCompressionPropertiesKey: [
          AVVideoAverageBitRateKey: 1_600_000,
          AVVideoProfileLevelKey: AVVideoProfileLevelH264MainAutoLevel,
        ],
      ]
      let input = AVAssetWriterInput(mediaType: .video, outputSettings: settings)
      input.expectsMediaDataInRealTime = true

      let attrs: [String: Any] = [
        kCVPixelBufferPixelFormatTypeKey as String: Int(kCVPixelFormatType_32BGRA),
        kCVPixelBufferWidthKey as String: Int(size.width),
        kCVPixelBufferHeightKey as String: Int(size.height),
      ]
      let pixelAdaptor = AVAssetWriterInputPixelBufferAdaptor(
        assetWriterInput: input,
        sourcePixelBufferAttributes: attrs
      )
      guard assetWriter.canAdd(input) else {
        errorMessage = "Video encoder could not be initialized"
        return
      }
      assetWriter.add(input)
      guard assetWriter.startWriting() else {
        errorMessage = assetWriter.error?.localizedDescription ?? "Could not start recording"
        return
      }
      assetWriter.startSession(atSourceTime: .zero)

      self.writer = assetWriter
      self.writerInput = input
      self.adaptor = pixelAdaptor
      self.outputURL = url
      self.targetWindow = window
      self.pixelSize = size
      self.recordingRect = clamped
      self.elapsedSeconds = 0
      self.startedAt = 0
      self.lastFrameAt = 0
      self.onFinished = onFinished
      self.isStopping = false
      self.isRecording = true

      let link = CADisplayLink(target: self, selector: #selector(handleDisplayLink(_:)))
      link.preferredFrameRateRange = CAFrameRateRange(minimum: 15, maximum: 20, preferred: 20)
      link.add(to: .main, forMode: .common)
      self.displayLink = link
    } catch {
      try? FileManager.default.removeItem(at: url)
      errorMessage = error.localizedDescription
    }
  }

  func stop() {
    guard isRecording, !isStopping else { return }
    isStopping = true
    displayLink?.invalidate()
    displayLink = nil

    let activeWriter = writer
    let activeInput = writerInput
    let url = outputURL
    let completion = onFinished
    let duration = max(1, elapsedSeconds)

    clearSessionHandles()
    isRecording = false
    recordingRect = .zero
    elapsedSeconds = 0

    guard let activeWriter, let activeInput, let url else {
      completion?(nil)
      return
    }
    activeInput.markAsFinished()
    Task { @MainActor in
      await activeWriter.finishWriting()
      let result: AreaVideoResult?
      if activeWriter.status == .completed,
        let data = try? Data(contentsOf: url),
        !data.isEmpty
      {
        let thumb = await Self.generateThumbnail(for: url)
        result = AreaVideoResult(data: data, durationSeconds: duration, thumbnailData: thumb)
      } else {
        result = nil
      }
      try? FileManager.default.removeItem(at: url)
      completion?(result)
    }
  }

  func cancel() {
    displayLink?.invalidate()
    displayLink = nil
    writer?.cancelWriting()
    if let url = outputURL {
      try? FileManager.default.removeItem(at: url)
    }
    clearSessionHandles()
    isRecording = false
    isStopping = false
    recordingRect = .zero
    elapsedSeconds = 0
  }

  private func clearSessionHandles() {
    writer = nil
    writerInput = nil
    adaptor = nil
    outputURL = nil
    targetWindow = nil
    onFinished = nil
  }

  @objc private func handleDisplayLink(_ link: CADisplayLink) {
    guard isRecording, !isStopping else { return }
    let now = link.timestamp
    if startedAt == 0 {
      startedAt = now
    }
    let elapsed = max(0, now - startedAt)
    let secs = Int(elapsed)
    if secs != elapsedSeconds {
      elapsedSeconds = secs
    }
    if elapsed >= Double(Self.maxDurationSeconds) {
      stop()
      return
    }
    if lastFrameAt > 0 && (now - lastFrameAt) < Self.targetInterval * 0.85 {
      return
    }
    guard let input = writerInput, input.isReadyForMoreMediaData,
      let adaptor, let pool = adaptor.pixelBufferPool,
      let window = targetWindow
    else { return }

    var bufferOut: CVPixelBuffer?
    guard CVPixelBufferPoolCreatePixelBuffer(nil, pool, &bufferOut) == kCVReturnSuccess,
      let pixelBuffer = bufferOut
    else { return }

    renderWindowRegion(window: window, into: pixelBuffer)
    let pts = CMTime(seconds: elapsed, preferredTimescale: 600)
    if adaptor.append(pixelBuffer, withPresentationTime: pts) {
      lastFrameAt = now
    }
  }

  private func renderWindowRegion(window: UIWindow, into pixelBuffer: CVPixelBuffer) {
    CVPixelBufferLockBaseAddress(pixelBuffer, [])
    defer { CVPixelBufferUnlockBaseAddress(pixelBuffer, []) }

    let width = Int(pixelSize.width)
    let height = Int(pixelSize.height)
    guard let base = CVPixelBufferGetBaseAddress(pixelBuffer) else { return }
    let bytesPerRow = CVPixelBufferGetBytesPerRow(pixelBuffer)
    let bitmapInfo = CGBitmapInfo.byteOrder32Little.rawValue | CGImageAlphaInfo.premultipliedFirst.rawValue
    guard let ctx = CGContext(
      data: base,
      width: width,
      height: height,
      bitsPerComponent: 8,
      bytesPerRow: bytesPerRow,
      space: CGColorSpaceCreateDeviceRGB(),
      bitmapInfo: bitmapInfo
    ) else { return }

    let scaleX = pixelSize.width / max(1, recordingRect.width)
    let scaleY = pixelSize.height / max(1, recordingRect.height)
    let drawRect = CGRect(
      x: -recordingRect.minX * scaleX,
      y: -recordingRect.minY * scaleY,
      width: window.bounds.width * scaleX,
      height: window.bounds.height * scaleY
    )

    ctx.translateBy(x: 0, y: pixelSize.height)
    ctx.scaleBy(x: 1, y: -1)
    UIGraphicsPushContext(ctx)
    window.drawHierarchy(in: drawRect, afterScreenUpdates: false)
    UIGraphicsPopContext()
  }

  private static func activeKeyWindow() -> UIWindow? {
    let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
    return scenes.first(where: { $0.activationState == .foregroundActive })?.keyWindow
      ?? scenes.first?.windows.first
  }

  private static func generateThumbnail(for url: URL) async -> Data? {
    let asset = AVURLAsset(url: url)
    let generator = AVAssetImageGenerator(asset: asset)
    generator.appliesPreferredTrackTransform = true
    generator.maximumSize = CGSize(width: 240, height: 240)
    guard let cgImage = try? await generator.image(at: .zero).image else { return nil }
    return UIImage(cgImage: cgImage).jpegData(compressionQuality: 0.78)
  }

  private static func computeOutputSize(for rect: CGRect, screenScale: CGFloat) -> CGSize {
    let scale = min(max(1.0, screenScale), 1.5)
    let rawW = rect.width * scale
    let rawH = rect.height * scale
    let downscale = min(1.0, maxEdgePx / max(1.0, max(rawW, rawH)))
    let w = max(16, Int(floor((rawW * downscale) / 2.0)) * 2)
    let h = max(16, Int(floor((rawH * downscale) / 2.0)) * 2)
    return CGSize(width: w, height: h)
  }
}

/// Non-intrusive red outline strictly outside the recorded area + floating Stop/Cancel pill.
struct VideoRecordingOverlayView: View {
  @Environment(ReviewStore.self) private var review

  var body: some View {
    GeometryReader { geo in
      let rect = review.videoRecorder.recordingRect
      let hudPos = Self.hudCenter(for: rect, in: geo.size)
      ZStack(alignment: .topLeading) {
        RoundedRectangle(cornerRadius: 6, style: .continuous)
          .stroke(Color.red, lineWidth: 2)
          .frame(width: rect.width + 6, height: rect.height + 6)
          .offset(x: rect.minX - 3, y: rect.minY - 3)
          .allowsHitTesting(false)

        FloatingBar {
          HStack(spacing: 8) {
            Circle()
              .fill(Color.red)
              .frame(width: 8, height: 8)
            Text(Self.formatClock(review.videoRecorder.elapsedSeconds, max: AreaVideoRecorder.maxDurationSeconds))
              .font(.subheadline.weight(.medium).monospacedDigit())
          }
          .padding(.horizontal, 8)

          Divider().frame(height: 18)

          Button {
            review.videoRecorder.stop()
          } label: {
            HStack(spacing: 5) {
              ContextIcon(.square, size: 12, strokeWidth: 2.25)
              CopyText(id: "dev.capture.stop", fallback: "Stop", textStyle: .subheadline, bold: true)
            }
          }
          .buttonStyle(ConcentricBarButtonStyle(active: true))

          Button {
            review.cancelVideoRecording()
          } label: {
            CopyText(id: "dev.capture.cancel", fallback: "Cancel", textStyle: .subheadline)
          }
          .buttonStyle(ConcentricBarButtonStyle(active: false))
          .keyboardShortcut(.cancelAction)
        }
        .position(hudPos)
      }
    }
    .ignoresSafeArea()
  }

  private static func formatClock(_ elapsed: Int, max: Int) -> String {
    let eMin = elapsed / 60
    let eSec = elapsed % 60
    let mMin = max / 60
    let mSec = max % 60
    return String(format: "%d:%02d / %d:%02d", eMin, eSec, mMin, mSec)
  }

  private static func hudCenter(for rect: CGRect, in size: CGSize) -> CGPoint {
    let hudHalfW: CGFloat = 130
    let hudH: CGFloat = 44
    let margin: CGFloat = 14
    let cx = min(max(hudHalfW + margin, rect.midX), max(hudHalfW + margin, size.width - hudHalfW - margin))
    if rect.minY >= hudH + margin * 2 + 20 {
      return CGPoint(x: cx, y: rect.minY - hudH * 0.5 - margin)
    }
    if rect.maxY + hudH + margin * 2 <= size.height {
      return CGPoint(x: cx, y: rect.maxY + hudH * 0.5 + margin)
    }
    return CGPoint(x: size.width * 0.5, y: 42)
  }
}

/// Compact inline preview player for recorded `.mp4` area videos inside `ReviewDrawerSheet`.
struct IssueVideoPreviewCard: View {
  let data: Data
  var durationSeconds: Int? = nil

  @State private var player: AVPlayer?
  @State private var tempURL: URL?

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      if let player {
        VideoPlayer(player: player)
          .frame(height: 180)
          .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
      }
      HStack(spacing: 8) {
        HStack(spacing: 4) {
          ContextIcon(.video, size: 13)
          CopyText(id: "dev.capture.area_video", fallback: "Area video", textStyle: .caption)
        }
          .font(.caption.weight(.medium))
          .foregroundStyle(.red)
        if let durationSeconds {
          Text(ReviewAttachmentFormatting.formatDuration(durationSeconds))
            .font(.caption.monospacedDigit())
            .foregroundStyle(.secondary)
        }
        Text(ByteCountFormatter.string(fromByteCount: Int64(data.count), countStyle: .file))
          .font(.caption.monospacedDigit())
          .foregroundStyle(.secondary)
      }
    }
    .onAppear {
      let url = FileManager.default.temporaryDirectory
        .appendingPathComponent("context-preview-\(UUID().uuidString).mp4")
      if (try? data.write(to: url, options: .atomic)) != nil {
        tempURL = url
        player = AVPlayer(url: url)
      }
    }
    .onDisappear {
      player?.pause()
      player = nil
      if let url = tempURL {
        try? FileManager.default.removeItem(at: url)
        tempURL = nil
      }
    }
  }
}
