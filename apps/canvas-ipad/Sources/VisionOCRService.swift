import CoreGraphics
import Foundation
import Vision

/// Off-main-thread Apple Vision handwriting recognition service for ink stroke clusters.
/// Runs strictly on-demand after ink mutations so `MTKView` stays paused at rest.
actor VisionOCRService {
  private let maxRenderDim: CGFloat = 1024.0
  private let clusterGapPt: Double = 48.0
  private let maxClusterStrokes: Int = 48

  func recognize(strokes: [CanvasPendingOcrStroke]) async -> [CanvasInkOcrPayload] {
    guard !strokes.isEmpty else { return [] }
    let clusters = buildClusters(strokes)
    var results: [CanvasInkOcrPayload] = []
    let nowMs = Int64(Date().timeIntervalSince1970 * 1000.0)

    for cluster in clusters {
      if Task.isCancelled { return [] }
      let recognized = recognizeCluster(cluster)
      guard let first = cluster.first else { continue }
      if let recognized {
        results.append(
          CanvasInkOcrPayload(
            node_id: first.node_id,
            ocr_text: recognized.text,
            confidence: recognized.confidence,
            lang: recognized.lang,
            updated_at_ms: nowMs
          )
        )
        for companion in cluster.dropFirst() {
          results.append(
            CanvasInkOcrPayload(
              node_id: companion.node_id,
              ocr_text: "",
              confidence: recognized.confidence,
              lang: recognized.lang,
              updated_at_ms: nowMs
            )
          )
        }
      } else {
        for stroke in cluster {
          results.append(
            CanvasInkOcrPayload(
              node_id: stroke.node_id,
              ocr_text: "",
              confidence: 0.0,
              lang: nil,
              updated_at_ms: nowMs
            )
          )
        }
      }
    }
    return results
  }

  private func buildClusters(_ strokes: [CanvasPendingOcrStroke]) -> [[CanvasPendingOcrStroke]] {
    var remaining = strokes
    var clusters: [[CanvasPendingOcrStroke]] = []

    while !remaining.isEmpty {
      let seed = remaining.removeFirst()
      var group = [seed]
      var groupBounds = rect(for: seed)
      var grew = true
      while grew {
        grew = false
        var nextRemaining: [CanvasPendingOcrStroke] = []
        for candidate in remaining {
          if group.count >= maxClusterStrokes {
            nextRemaining.append(candidate)
            continue
          }
          let candRect = rect(for: candidate)
          let expanded = groupBounds.insetBy(dx: -clusterGapPt, dy: -clusterGapPt)
          if expanded.intersects(candRect) {
            group.append(candidate)
            groupBounds = groupBounds.union(candRect)
            grew = true
          } else {
            nextRemaining.append(candidate)
          }
        }
        remaining = nextRemaining
      }
      clusters.append(group)
    }
    return clusters
  }

  private func rect(for stroke: CanvasPendingOcrStroke) -> CGRect {
    let w = max(stroke.bounds.width, Double(stroke.base_width), 4.0)
    let h = max(stroke.bounds.height, Double(stroke.base_width), 4.0)
    return CGRect(x: stroke.bounds.x, y: stroke.bounds.y, width: w, height: h)
  }

  private func renderClusterImage(_ cluster: [CanvasPendingOcrStroke]) -> CGImage? {
    guard let first = cluster.first else { return nil }
    var unionRect = rect(for: first)
    for stroke in cluster.dropFirst() {
      unionRect = unionRect.union(rect(for: stroke))
    }
    let padded = unionRect.insetBy(dx: -24.0, dy: -24.0)
    guard padded.width > 1.0, padded.height > 1.0 else { return nil }

    let rawScale = min(maxRenderDim / padded.width, maxRenderDim / padded.height)
    let scale = max(1.0, min(3.0, rawScale))
    let pixelW = max(32, min(Int(maxRenderDim), Int((padded.width * scale).rounded(.up))))
    let pixelH = max(32, min(Int(maxRenderDim), Int((padded.height * scale).rounded(.up))))

    let colorSpace = CGColorSpaceCreateDeviceRGB()
    guard
      let ctx = CGContext(
        data: nil,
        width: pixelW,
        height: pixelH,
        bitsPerComponent: 8,
        bytesPerRow: 0,
        space: colorSpace,
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
      )
    else {
      return nil
    }

    ctx.setFillColor(CGColor(red: 1.0, green: 1.0, blue: 1.0, alpha: 1.0))
    ctx.fill(CGRect(x: 0, y: 0, width: pixelW, height: pixelH))

    // Flip Y so canvas top-left world coordinates render upright into CGImage.
    ctx.translateBy(x: 0, y: CGFloat(pixelH))
    ctx.scaleBy(x: scale, y: -scale)
    ctx.translateBy(x: -padded.minX, y: -padded.minY)

    ctx.setStrokeColor(CGColor(red: 0.0, green: 0.0, blue: 0.0, alpha: 1.0))
    ctx.setLineCap(.round)
    ctx.setLineJoin(.round)

    for stroke in cluster {
      let pts = stroke.abs_points
      guard !pts.isEmpty else { continue }
      ctx.setLineWidth(CGFloat(max(stroke.base_width, 2.0)))
      ctx.beginPath()
      ctx.move(to: CGPoint(x: stroke.origin.x, y: stroke.origin.y))
      for pt in pts {
        ctx.addLine(to: CGPoint(x: pt.x, y: pt.y))
      }
      ctx.strokePath()
    }
    return ctx.makeImage()
  }

  private func recognizeCluster(
    _ cluster: [CanvasPendingOcrStroke]
  ) -> (text: String, confidence: Float, lang: String?)? {
    guard let cgImage = renderClusterImage(cluster) else { return nil }
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.usesLanguageCorrection = true

    let handler = VNImageRequestHandler(cgImage: cgImage, options: [:])
    do {
      try handler.perform([request])
    } catch {
      return nil
    }

    guard let observations = request.results, !observations.isEmpty else {
      return nil
    }

    var lines: [String] = []
    var confidenceSum: Float = 0.0
    for obs in observations {
      guard let top = obs.topCandidates(1).first else { continue }
      let trimmed = top.string.trimmingCharacters(in: .whitespacesAndNewlines)
      guard !trimmed.isEmpty else { continue }
      lines.append(trimmed)
      confidenceSum += max(0.0, min(1.0, top.confidence))
    }

    guard !lines.isEmpty else { return nil }
    let avgConf = confidenceSum / Float(lines.count)
    let lang = request.recognitionLanguages.first
    return (lines.joined(separator: " "), max(0.0, min(1.0, avgConf)), lang)
  }
}
