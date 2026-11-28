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
    guard !boxes.isEmpty, let image = UIImage(data: pngData), let cg = image.cgImage else {
      return pngData
    }
    let w = CGFloat(cg.width)
    let h = CGFloat(cg.height)
    let format = UIGraphicsImageRendererFormat()
    format.scale = 1.0
    format.opaque = true

    if mode == .crop {
      let rect = cropUnion(width: w, height: h, boxes: boxes)
      guard let cropped = cg.cropping(to: rect) else { return pngData }
      return UIImage(cgImage: cropped, scale: image.scale, orientation: image.imageOrientation).pngData()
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

  var body: some View {
    GeometryReader { geo in
      let size = geo.size
      let isVideo = captureKind == .video
      ZStack(alignment: .top) {
        if !isVideo, let data = review.pendingScreenshot, let uiImg = UIImage(data: data) {
          Image(uiImage: uiImg)
            .resizable()
            .aspectRatio(contentMode: .fill)
            .frame(width: size.width, height: size.height)
            .clipped()
        } else {
          Color.black.opacity(isVideo ? 0.14 : 0.2)
        }

        // Dimmed spotlight backdrop with cutouts for every drawn highlight box
        Canvas { ctx, canvasSize in
          var path = Path()
          path.addRect(CGRect(origin: .zero, size: canvasSize))
          if !isVideo {
            for b in boxes {
              path.addRect(CGRect(x: b.x * canvasSize.width, y: b.y * canvasSize.height, width: b.w * canvasSize.width, height: b.h * canvasSize.height))
            }
          }
          if let drag = activeDrag {
            path.addRect(drag)
          }
          let dimAlpha = (isVideo ? (activeDrag == nil ? 0.14 : 0.34) : (boxes.isEmpty && activeDrag == nil ? 0.18 : 0.38))
          ctx.fill(path, with: .color(.black.opacity(dimAlpha)), style: FillStyle(eoFill: true))

          if !isVideo {
            for b in boxes {
              let r = CGRect(x: b.x * canvasSize.width, y: b.y * canvasSize.height, width: b.w * canvasSize.width, height: b.h * canvasSize.height)
              ctx.stroke(Path(r), with: .color(.black.opacity(0.7)), lineWidth: 5)
              ctx.stroke(Path(r), with: .color(gold), lineWidth: 2.5)
            }
          }
          if let drag = activeDrag {
            ctx.stroke(Path(drag), with: .color(.black.opacity(0.7)), lineWidth: 5)
            ctx.stroke(Path(drag), with: .color(isVideo ? Color.red : gold), lineWidth: 2.5)
          }
        }
        .contentShape(Rectangle())
        .gesture(
          DragGesture(minimumDistance: 0, coordinateSpace: .local)
            .onChanged { value in
              let r = normalizedDragRect(start: value.startLocation, current: value.location)
              if r.width >= 10 || r.height >= 10 {
                activeDrag = r
              }
            }
            .onEnded { value in
              let r = normalizedDragRect(start: value.startLocation, current: value.location)
              activeDrag = nil
              if isVideo {
                let recordRect: CGRect
                if r.width >= 24 && r.height >= 24 {
                  recordRect = r
                } else {
                  let sideW: CGFloat = min(320, size.width)
                  let sideH: CGFloat = min(220, size.height)
                  recordRect = CGRect(
                    x: max(0, min(size.width - sideW, value.location.x - sideW * 0.5)),
                    y: max(0, min(size.height - sideH, value.location.y - sideH * 0.5)),
                    width: sideW,
                    height: sideH
                  )
                }
                review.startVideoRecording(rect: recordRect)
                return
              }
              let boxRect: CGRect
              if r.width >= 12 || r.height >= 12 {
                boxRect = r
              } else {
                // Point-and-click tap: drop a 96x96pt callout centered on the tap
                let tapSide: CGFloat = 96
                boxRect = CGRect(
                  x: max(0, min(size.width - tapSide, value.location.x - tapSide * 0.5)),
                  y: max(0, min(size.height - tapSide, value.location.y - tapSide * 0.5)),
                  width: min(tapSide, size.width),
                  height: min(tapSide, size.height)
                )
              }
              let w = max(1, size.width)
              let h = max(1, size.height)
              let nx = max(0, min(1, boxRect.minX / w))
              let ny = max(0, min(1, boxRect.minY / h))
              let nw = max(0.01, min(1 - nx, boxRect.width / w))
              let nh = max(0.01, min(1 - ny, boxRect.height / h))
              boxes.append(NormHighlightBox(x: nx, y: ny, w: nw, h: nh))
            }
        )

        // Top floating instruction & action bar
        FloatingBar {
          Picker("Capture", selection: $captureKind) {
            ForEach(CaptureKind.allCases, id: \.self) { kind in
              Text(kind.rawValue).tag(kind)
            }
          }
          .pickerStyle(.segmented)
          .frame(width: 132)

          Divider().frame(height: 18)

          if isVideo {
            Text("Drag area to record")
              .font(.subheadline.weight(.medium))
              .padding(.horizontal, 8)
          } else {
            Text(boxes.isEmpty ? "Tap or drag to highlight" : "\(boxes.count) region\(boxes.count == 1 ? "" : "s")")
              .font(.subheadline.weight(.medium))
              .padding(.horizontal, 8)

            Divider().frame(height: 18)

            Picker("Mode", selection: $mode) {
              ForEach(ShotAnnotateMode.allCases, id: \.self) { m in
                Text(m.rawValue).tag(m)
              }
            }
            .pickerStyle(.segmented)
            .frame(width: 164)

            if !boxes.isEmpty {
              Button {
                _ = boxes.popLast()
              } label: {
                Image(systemName: "arrow.uturn.backward")
                  .font(.body.weight(.medium))
              }
              .buttonStyle(ConcentricBarButtonStyle(active: false))
              .accessibilityLabel("Undo highlight")
            }
          }

          Divider().frame(height: 18)

          Button {
            review.isCapturingRegion = false
            review.startRegionCaptureInVideoMode = false
          } label: {
            Text("Cancel")
              .font(.body)
          }
          .buttonStyle(ConcentricBarButtonStyle(active: false))

          if !isVideo {
            Button {
              finishCapture(openSheet: true, viewport: size)
            } label: {
              Text("Add Note")
                .font(.body.weight(.medium))
            }
            .buttonStyle(ConcentricBarButtonStyle(active: false))

            Button {
              finishCapture(openSheet: false, viewport: size)
            } label: {
              HStack(spacing: 6) {
                Image(systemName: "paperplane.fill")
                  .font(.subheadline.weight(.semibold))
                Text("Send Shot")
                  .font(.body.weight(.semibold))
              }
            }
            .buttonStyle(ConcentricBarButtonStyle(active: true))
          }
        }
        .padding(.top, 18)
        .padding(.horizontal, 16)
      }
    }
    .ignoresSafeArea()
    .onAppear {
      captureKind = review.startRegionCaptureInVideoMode ? .video : .screenshot
      review.startRegionCaptureInVideoMode = false
    }
    .onChange(of: captureKind) { _, next in
      if next == .screenshot && review.pendingScreenshot == nil {
        review.pendingScreenshot = review.captureKeyWindowPNG()
      }
    }
  }

  private func normalizedDragRect(start: CGPoint, current: CGPoint) -> CGRect {
    CGRect(
      x: min(start.x, current.x),
      y: min(start.y, current.y),
      width: abs(current.x - start.x),
      height: abs(current.y - start.y)
    )
  }

  private func finishCapture(openSheet: Bool, viewport: CGSize) {
    let finalShot: Data?
    if let raw = review.pendingScreenshot, !boxes.isEmpty {
      finalShot = ShotAnnotatorRenderer.render(pngData: raw, boxes: boxes, mode: mode) ?? raw
    } else {
      finalShot = review.pendingScreenshot
    }
    review.isCapturingRegion = false
    if openSheet {
      review.pendingScreenshot = finalShot
      review.autoAttachPendingShot = true
      review.isSheetOpen = true
    } else {
      let label = boxes.isEmpty ? "Visual issue (canvas screenshot)" : "Visual issue (highlighted region)"
      review.createIssue(
        title: label,
        intent: .style,
        later: false,
        imageData: finalShot,
        imageExt: "png",
        viewport: viewport
      )
      review.pendingScreenshot = nil
    }
  }
}
