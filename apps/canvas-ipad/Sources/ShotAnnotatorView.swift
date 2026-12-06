import SwiftUI
import UIKit

/// Normalized 0..1 highlight box matching Web `shot-annotate.ts`.
struct NormHighlightBox: Identifiable, Equatable, Sendable {
  let id = UUID()
  let x: CGFloat
  let y: CGFloat
  let w: CGFloat
  let h: CGFloat
}

enum ShotAnnotateMode: String, CaseIterable, Sendable {
  case highlight = "Highlight"
  case crop = "Crop"
}

private enum CaptureKind: String, CaseIterable, Sendable {
  case screenshot = "Shot"
  case video = "Video"
}

/// Bakes gold spotlight highlight boxes or crops to the highlighted region (matching Web `shot-annotate.ts`).
enum ShotAnnotatorRenderer {
  static func render(pngData: Data, boxes: [NormHighlightBox], mode: ShotAnnotateMode) -> Data? {
    guard !boxes.isEmpty, let rawImage = UIImage(data: pngData) else {
      return pngData
    }
    let image = normalizedUpImage(rawImage)
    guard let cg = image.cgImage else { return pngData }
    let w = CGFloat(cg.width)
    let h = CGFloat(cg.height)
    let format = UIGraphicsImageRendererFormat()
    format.scale = 1.0
    format.opaque = true

    if mode == .crop {
      let rect = cropUnion(width: w, height: h, boxes: boxes)
      guard let cropped = cg.cropping(to: rect) else { return pngData }
      return UIImage(cgImage: cropped, scale: image.scale, orientation: .up).pngData()
    }

    let renderer = UIGraphicsImageRenderer(size: CGSize(width: w, height: h), format: format)
    let out = renderer.image { ctx in
      let cgCtx = ctx.cgContext
      image.draw(in: CGRect(x: 0, y: 0, width: w, height: h))

      let pxBoxes = boxes.map { CGRect(x: $0.x * w, y: $0.y * h, width: $0.w * w, height: $0.h * h) }
      cgCtx.saveGState()
      cgCtx.addRect(CGRect(x: 0, y: 0, width: w, height: h))
      for b in pxBoxes { cgCtx.addRect(b) }
      cgCtx.setFillColor(UIColor.black.withAlphaComponent(0.38).cgColor)
      cgCtx.fillPath(using: .evenOdd)
      cgCtx.restoreGState()

      let stroke = max(2.0, round(min(w, h) * 0.0035))
      let gold = UIColor(red: 251.0 / 255.0, green: 191.0 / 255.0, blue: 36.0 / 255.0, alpha: 1.0)
      for b in pxBoxes {
        cgCtx.saveGState()
        cgCtx.setStrokeColor(UIColor.black.withAlphaComponent(0.72).cgColor)
        cgCtx.setLineWidth(stroke + 3.0)
        cgCtx.stroke(b)
        cgCtx.setStrokeColor(gold.cgColor)
        cgCtx.setLineWidth(stroke)
        cgCtx.stroke(b)
        cgCtx.restoreGState()
      }
    }
    return out.pngData()
  }

  /// Normalizes EXIF-rotated photos (e.g. from PhotosPicker) into `.up` pixel orientation.
  private static func normalizedUpImage(_ image: UIImage) -> UIImage {
    guard image.imageOrientation != .up else { return image }
    let format = UIGraphicsImageRendererFormat()
    format.scale = image.scale
    format.opaque = false
    let renderer = UIGraphicsImageRenderer(size: image.size, format: format)
    return renderer.image { _ in
      image.draw(in: CGRect(origin: .zero, size: image.size))
    }
  }

  private static func cropUnion(width w: CGFloat, height h: CGFloat, boxes: [NormHighlightBox]) -> CGRect {
    let pad = round(min(w, h) * 0.015)
    var x1 = w
    var y1 = h
    var x2: CGFloat = 0
    var y2: CGFloat = 0
    for b in boxes {
      x1 = min(x1, b.x * w)
      y1 = min(y1, b.y * h)
      x2 = max(x2, (b.x + b.w) * w)
      y2 = max(y2, (b.y + b.h) * h)
    }
    let cx = max(0, floor(x1 - pad))
    let cy = max(0, floor(y1 - pad))
    let cw = max(8, min(w - cx, ceil(x2 + pad) - cx))
    let ch = max(8, min(h - cy, ceil(y2 + pad) - cy))
    return CGRect(x: cx, y: cy, width: cw, height: ch)
  }
}

/// Full-screen point-or-drag region capture & spotlight annotator for Apple Pencil and touch.
struct RegionCaptureOverlay: View {
  @Environment(ReviewStore.self) private var review

  @State private var boxes: [NormHighlightBox] = []
  @State private var activeDrag: CGRect?
  @State private var mode: ShotAnnotateMode = .highlight
  @State private var captureKind: CaptureKind = .screenshot

  private let gold = Color(red: 251.0 / 255.0, green: 191.0 / 255.0, blue: 36.0 / 255.0)

  private var isAnnotatingExisting: Bool {
    if case .annotateInSheet = review.captureTarget { return true }
    return false
  }

  private var isReplacing: Bool {
    if case .replaceInSheet = review.captureTarget { return true }
    return false
  }

  private var nextShotNumber: Int {
    review.pendingAttachments.count + 1
  }

  private var hudInstruction: String {
    let isVideo = captureKind == .video && !isAnnotatingExisting
    if isVideo {
      if isReplacing { return "Drag area to re-record" }
      if review.pendingAttachments.count > 0 {
        return "Drag area to add video #\(nextShotNumber)"
      }
      return "Drag area to record"
    }
    if !boxes.isEmpty {
      return "\(boxes.count) region\(boxes.count == 1 ? "" : "s")"
    }
    if isReplacing { return "Drag to replace shot" }
    if case .appendToSheet = review.captureTarget, review.pendingAttachments.count > 0 {
      return "Drag to add shot #\(nextShotNumber)"
    }
    return "Tap or drag to highlight"
  }

  private var sheetConfirmLabel: String {
    switch review.captureTarget {
    case .annotateInSheet:
      return "Done"
    case .replaceInSheet:
      return "Replace Shot"
    case .appendToSheet:
      return review.pendingAttachments.count > 0 ? "Add Shot #\(nextShotNumber)" : "Add Shot"
    case .fresh:
      return "Add Note"
    }
  }

  var body: some View {
    GeometryReader { geo in
      let size = geo.size
      let isVideo = captureKind == .video && !isAnnotatingExisting
      let backdropImage = !isVideo ? review.regionBackdropPNG.flatMap(UIImage.init(data:)) : nil
      let imageFrame = computeImageFrame(for: backdropImage, in: size)

      ZStack(alignment: .top) {
        if isAnnotatingExisting {
          Color.black.opacity(0.82)
        }

        if let uiImg = backdropImage {
          Image(uiImage: uiImg)
            .resizable()
            .frame(width: imageFrame.width, height: imageFrame.height)
            .position(x: imageFrame.midX, y: imageFrame.midY)
        } else {
          Color.black.opacity(isVideo ? 0.14 : 0.2)
        }

        spotlightCanvas(isVideo: isVideo, imageFrame: imageFrame, canvasSize: size)
          .contentShape(Rectangle())
          .gesture(captureGesture(isVideo: isVideo, imageFrame: imageFrame, canvasSize: size))

        topBar(isVideo: isVideo, viewport: size)
          .padding(.top, 18)
          .padding(.horizontal, 16)
      }
    }
    .ignoresSafeArea()
    .onAppear {
      if case .annotateInSheet(let id) = review.captureTarget,
        let att = review.pendingAttachments.first(where: { $0.id == id })
      {
        captureKind = .screenshot
        boxes = att.boxes
        mode = att.mode
      } else {
        captureKind = review.startRegionCaptureInVideoMode ? .video : .screenshot
        boxes = []
        mode = .highlight
      }
      review.startRegionCaptureInVideoMode = false
    }
    .onChange(of: captureKind) { _, next in
      if next == .screenshot && !isAnnotatingExisting && review.regionBackdropPNG == nil {
        review.regionBackdropPNG = review.captureKeyWindowPNG()
      }
    }
  }

  private func spotlightCanvas(isVideo: Bool, imageFrame: CGRect, canvasSize: CGSize) -> some View {
    Canvas { ctx, size in
      var path = Path()
      path.addRect(isAnnotatingExisting ? imageFrame : CGRect(origin: .zero, size: size))
      if !isVideo {
        for b in boxes {
          path.addRect(boxRectInCanvas(b, imageFrame: imageFrame))
        }
      }
      if let drag = activeDrag {
        path.addRect(drag)
      }
      let dimAlpha = isVideo
        ? (activeDrag == nil ? 0.14 : 0.34)
        : (boxes.isEmpty && activeDrag == nil ? (isAnnotatingExisting ? 0.08 : 0.18) : 0.38)
      ctx.fill(path, with: .color(.black.opacity(dimAlpha)), style: FillStyle(eoFill: true))

      if !isVideo {
        for b in boxes {
          let r = boxRectInCanvas(b, imageFrame: imageFrame)
          ctx.stroke(Path(r), with: .color(.black.opacity(0.7)), lineWidth: 5)
          ctx.stroke(Path(r), with: .color(gold), lineWidth: 2.5)
        }
      }
      if let drag = activeDrag {
        ctx.stroke(Path(drag), with: .color(.black.opacity(0.7)), lineWidth: 5)
        ctx.stroke(Path(drag), with: .color(isVideo ? Color.red : gold), lineWidth: 2.5)
      }
    }
  }

  private func captureGesture(isVideo: Bool, imageFrame: CGRect, canvasSize: CGSize) -> some Gesture {
    DragGesture(minimumDistance: 0, coordinateSpace: .local)
      .onChanged { value in
        let r = normalizedDragRect(start: value.startLocation, current: value.location)
        let clipped = isVideo ? r : r.intersection(imageFrame)
        if !clipped.isNull && (clipped.width >= 10 || clipped.height >= 10) {
          activeDrag = clipped
        }
      }
      .onEnded { value in
        let raw = normalizedDragRect(start: value.startLocation, current: value.location)
        activeDrag = nil
        if isVideo {
          let recordRect: CGRect
          if raw.width >= 24 && raw.height >= 24 {
            recordRect = raw
          } else {
            let sideW: CGFloat = min(320, canvasSize.width)
            let sideH: CGFloat = min(220, canvasSize.height)
            recordRect = CGRect(
              x: max(0, min(canvasSize.width - sideW, value.location.x - sideW * 0.5)),
              y: max(0, min(canvasSize.height - sideH, value.location.y - sideH * 0.5)),
              width: sideW,
              height: sideH
            )
          }
          review.startVideoRecording(rect: recordRect)
          return
        }

        let boxRect: CGRect
        if raw.width >= 12 || raw.height >= 12 {
          let clipped = raw.intersection(imageFrame)
          guard !clipped.isNull, clipped.width >= 6, clipped.height >= 6 else { return }
          boxRect = clipped
        } else {
          guard imageFrame.contains(value.location) else { return }
          let tapSide: CGFloat = min(96, min(imageFrame.width, imageFrame.height))
          boxRect = CGRect(
            x: max(imageFrame.minX, min(imageFrame.maxX - tapSide, value.location.x - tapSide * 0.5)),
            y: max(imageFrame.minY, min(imageFrame.maxY - tapSide, value.location.y - tapSide * 0.5)),
            width: tapSide,
            height: tapSide
          )
        }
        let w = max(1, imageFrame.width)
        let h = max(1, imageFrame.height)
        let nx = max(0, min(1, (boxRect.minX - imageFrame.minX) / w))
        let ny = max(0, min(1, (boxRect.minY - imageFrame.minY) / h))
        let nw = max(0.01, min(1 - nx, boxRect.width / w))
        let nh = max(0.01, min(1 - ny, boxRect.height / h))
        boxes.append(NormHighlightBox(x: nx, y: ny, w: nw, h: nh))
      }
  }

  private func topBar(isVideo: Bool, viewport: CGSize) -> some View {
    FloatingBar {
      if !isAnnotatingExisting {
        Picker(review.entry(id: "dev.capture.picker_capture")?.template ?? "Capture", selection: $captureKind) {
          ForEach(CaptureKind.allCases, id: \.self) { kind in
            Text(kind.rawValue).tag(kind)
          }
        }
        .pickerStyle(.segmented)
        .frame(width: 132)

        Divider().frame(height: 18)
      }

      Text(hudInstruction)
        .font(.subheadline.weight(.medium))
        .padding(.horizontal, 8)
        .lineLimit(1)

      if !isVideo {
        if viewport.width >= 700 || !boxes.isEmpty {
          Divider().frame(height: 18)

          Picker(review.entry(id: "dev.capture.picker_mode")?.template ?? "Mode", selection: $mode) {
            ForEach(ShotAnnotateMode.allCases, id: \.self) { m in
              Text(m.rawValue).tag(m)
            }
          }
          .pickerStyle(.segmented)
          .frame(width: 156)
        }

        if !boxes.isEmpty {
          Button {
            _ = boxes.popLast()
          } label: {
            ContextIcon(.undo, size: 16)
          }
          .buttonStyle(ConcentricBarButtonStyle(active: false))
          .accessibilityLabel("Undo highlight")

          if boxes.count > 1 {
            Button {
              boxes.removeAll()
            } label: {
              CopyText(id: "dev.shot.clear", fallback: "Clear", textStyle: .subheadline)
            }
            .buttonStyle(ConcentricBarButtonStyle(active: false))
          }
        }
      }

      Divider().frame(height: 18)

      Button {
        review.cancelRegionCapture()
      } label: {
        CopyText(id: "dev.capture.cancel", fallback: "Cancel", textStyle: .body)
      }
      .buttonStyle(ConcentricBarButtonStyle(active: false))
      .keyboardShortcut(.cancelAction)

      if !isVideo {
        if review.captureTarget == .fresh {
          Button {
            review.finishRegionScreenshot(boxes: boxes, mode: mode, openSheet: true, viewport: viewport)
          } label: {
            Text(sheetConfirmLabel)
              .font(.body.weight(.medium))
          }
          .buttonStyle(ConcentricBarButtonStyle(active: false))

          Button {
            review.finishRegionScreenshot(boxes: boxes, mode: mode, openSheet: false, viewport: viewport)
          } label: {
            HStack(spacing: 6) {
              ContextIcon(.send, size: 15, strokeWidth: 2.1)
              CopyText(id: "dev.shot.send_shot", fallback: "Send Shot", textStyle: .body, bold: true)
            }
          }
          .buttonStyle(ConcentricBarButtonStyle(active: true))
          .keyboardShortcut(.return, modifiers: [])
        } else {
          Button {
            review.finishRegionScreenshot(boxes: boxes, mode: mode, openSheet: true, viewport: viewport)
          } label: {
            Text(sheetConfirmLabel)
              .font(.body.weight(.semibold))
          }
          .buttonStyle(ConcentricBarButtonStyle(active: true))
          .keyboardShortcut(.return, modifiers: [])
        }
      }
    }
  }

  private func computeImageFrame(for image: UIImage?, in size: CGSize) -> CGRect {
    guard isAnnotatingExisting, let image, image.size.width > 0, image.size.height > 0 else {
      return CGRect(origin: .zero, size: size)
    }
    let topInset: CGFloat = 86
    let sideInset: CGFloat = 24
    let bottomInset: CGFloat = 28
    let availW = max(120, size.width - sideInset * 2)
    let availH = max(120, size.height - topInset - bottomInset)
    let scale = min(availW / image.size.width, availH / image.size.height)
    let w = image.size.width * scale
    let h = image.size.height * scale
    return CGRect(
      x: (size.width - w) * 0.5,
      y: topInset + (availH - h) * 0.5,
      width: w,
      height: h
    )
  }

  private func boxRectInCanvas(_ box: NormHighlightBox, imageFrame: CGRect) -> CGRect {
    CGRect(
      x: imageFrame.minX + box.x * imageFrame.width,
      y: imageFrame.minY + box.y * imageFrame.height,
      width: box.w * imageFrame.width,
      height: box.h * imageFrame.height
    )
  }

  private func normalizedDragRect(start: CGPoint, current: CGPoint) -> CGRect {
    CGRect(
      x: min(start.x, current.x),
      y: min(start.y, current.y),
      width: abs(current.x - start.x),
      height: abs(current.y - start.y)
    )
  }
}
