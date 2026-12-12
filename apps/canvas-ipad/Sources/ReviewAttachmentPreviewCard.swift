import SwiftUI
import UIKit

/// Active preview surface for the selected screenshot (inline highlight/crop) or video playback.
struct ActiveAttachmentPreviewCard: View {
  @Environment(ReviewStore.self) private var review
  let attachment: PendingReviewAttachment

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      if attachment.isVideo {
        IssueVideoPreviewCard(
          data: attachment.data,
          durationSeconds: attachment.videoDurationSeconds
        )
        .id(attachment.id)

        HStack(spacing: 8) {
          Spacer()
          cardPillButton(label: "Retake", icon: .rotateCw) {
            review.beginCaptureFromSheet(videoMode: true, replaceAttachmentId: attachment.id)
          }
          cardRemoveButton { review.removeAttachment(attachment.id) }
        }
      } else if let uiImage = UIImage(data: attachment.data) {
        InlineShotAnnotatorCanvas(
          image: uiImage,
          boxes: attachment.boxes,
          mode: attachment.mode,
          onAddBox: { box in
            review.updateAttachmentAnnotations(id: attachment.id, boxes: attachment.boxes + [box], mode: attachment.mode)
          }
        )

        imageControlsBar
      }
    }
    .padding(8)
    .background(
      Color.primary.opacity(0.04),
      in: RoundedRectangle(cornerRadius: 12, style: .continuous)
    )
    .overlay(
      RoundedRectangle(cornerRadius: 12, style: .continuous)
        .strokeBorder(Color.primary.opacity(0.12), lineWidth: 1)
    )
  }

  private var imageControlsBar: some View {
    ScrollView(.horizontal, showsIndicators: false) {
      HStack(spacing: 6) {
        if attachment.boxes.isEmpty {
          CopyText(id: "dev.shot.drag_hint", fallback: "Drag on image to highlight", textStyle: .caption)
            .foregroundStyle(.secondary)
            .padding(.horizontal, 4)
        } else {
          ForEach(ShotAnnotateMode.allCases, id: \.self) { m in
            let selected = attachment.mode == m
            Button {
              review.updateAttachmentAnnotations(id: attachment.id, boxes: attachment.boxes, mode: m)
            } label: {
              Text(m.rawValue)
                .font(.caption.weight(selected ? .semibold : .medium))
                .padding(.horizontal, 10)
                .frame(minHeight: 32)
                .background(
                  selected ? Color.primary : Color.primary.opacity(0.08),
                  in: RoundedRectangle(cornerRadius: 7, style: .continuous)
                )
                .foregroundStyle(selected ? Color(uiColor: .systemBackground) : Color.primary)
            }
            .buttonStyle(.plain)
          }

          cardPillButton(label: "Undo", icon: .undo) {
            guard !attachment.boxes.isEmpty else { return }
            review.updateAttachmentAnnotations(id: attachment.id, boxes: Array(attachment.boxes.dropLast()), mode: attachment.mode)
          }

          cardPillButton(label: "Clear", icon: nil) {
            review.updateAttachmentAnnotations(id: attachment.id, boxes: [], mode: attachment.mode)
          }
        }

        Divider().frame(height: 16)

        cardPillButton(label: "Expand", icon: .maximize) {
          review.beginAnnotateFromSheet(attachmentId: attachment.id)
        }
        cardPillButton(label: "Retake", icon: .rotateCw) {
          review.beginCaptureFromSheet(videoMode: false, replaceAttachmentId: attachment.id)
        }
        cardRemoveButton { review.removeAttachment(attachment.id) }
      }
    }
  }

  private func cardPillButton(label: String, icon: ContextIconName?, action: @escaping () -> Void) -> some View {
    Button(action: action) {
      HStack(spacing: 4) {
        if let icon {
          ContextIcon(icon, size: 13)
        }
        Text(label)
          .font(.caption.weight(.medium))
      }
      .padding(.horizontal, 10)
      .frame(minHeight: 32)
      .background(
        Color.primary.opacity(0.08),
        in: RoundedRectangle(cornerRadius: 7, style: .continuous)
      )
      .foregroundStyle(.primary)
    }
    .buttonStyle(.plain)
  }

  private func cardRemoveButton(action: @escaping () -> Void) -> some View {
    Button(role: .destructive, action: action) {
      ContextIcon(.x, size: 13, strokeWidth: 2.25)
        .frame(width: 32, height: 32)
        .background(
          Color.red.opacity(0.12),
          in: RoundedRectangle(cornerRadius: 7, style: .continuous)
        )
        .foregroundStyle(.red)
    }
    .buttonStyle(.plain)
    .accessibilityLabel("Remove attachment")
  }
}

/// Interactive touch & Apple Pencil annotation surface matching the image's exact aspect ratio.
private struct InlineShotAnnotatorCanvas: View {
  let image: UIImage
  let boxes: [NormHighlightBox]
  let mode: ShotAnnotateMode
  let onAddBox: (NormHighlightBox) -> Void

  @State private var activeDrag: CGRect?

  private let gold = Color(red: 251.0 / 255.0, green: 191.0 / 255.0, blue: 36.0 / 255.0)

  var body: some View {
    Image(uiImage: image)
      .resizable()
      .aspectRatio(contentMode: .fit)
      .frame(maxHeight: 220)
      .overlay {
        GeometryReader { geo in
          let size = geo.size
          Canvas { ctx, canvasSize in
            if !boxes.isEmpty || activeDrag != nil {
              var path = Path()
              path.addRect(CGRect(origin: .zero, size: canvasSize))
              for b in boxes {
                path.addRect(
                  CGRect(
                    x: b.x * canvasSize.width,
                    y: b.y * canvasSize.height,
                    width: b.w * canvasSize.width,
                    height: b.h * canvasSize.height
                  )
                )
              }
              if let drag = activeDrag {
                path.addRect(drag)
              }
              let dimAlpha: Double = mode == .crop ? 0.56 : 0.36
              ctx.fill(path, with: .color(.black.opacity(dimAlpha)), style: FillStyle(eoFill: true))
            }

            for b in boxes {
              let r = CGRect(
                x: b.x * canvasSize.width,
                y: b.y * canvasSize.height,
                width: b.w * canvasSize.width,
                height: b.h * canvasSize.height
              )
              ctx.stroke(Path(r), with: .color(.black.opacity(0.7)), lineWidth: 4)
              ctx.stroke(Path(r), with: .color(gold), lineWidth: 2)
            }

            if let drag = activeDrag {
              ctx.stroke(Path(drag), with: .color(.black.opacity(0.7)), lineWidth: 4)
              ctx.stroke(Path(drag), with: .color(gold), lineWidth: 2)
            }
          }
          .contentShape(Rectangle())
          .highPriorityGesture(
            DragGesture(minimumDistance: 2, coordinateSpace: .local)
              .onChanged { value in
                let r = clampedRect(start: value.startLocation, current: value.location, in: size)
                if r.width >= 8 || r.height >= 8 {
                  activeDrag = r
                }
              }
              .onEnded { value in
                let r = clampedRect(start: value.startLocation, current: value.location, in: size)
                activeDrag = nil
                guard r.width >= 8 || r.height >= 8, size.width > 1, size.height > 1 else { return }
                let nx = max(0, min(1, r.minX / size.width))
                let ny = max(0, min(1, r.minY / size.height))
                let nw = max(0.02, min(1 - nx, r.width / size.width))
                let nh = max(0.02, min(1 - ny, r.height / size.height))
                onAddBox(NormHighlightBox(x: nx, y: ny, w: nw, h: nh))
              }
          )
        }
      }
      .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
      .frame(maxWidth: .infinity, alignment: .center)
  }

  private func clampedRect(start: CGPoint, current: CGPoint, in size: CGSize) -> CGRect {
    let x1 = max(0, min(size.width, min(start.x, current.x)))
    let y1 = max(0, min(size.height, min(start.y, current.y)))
    let x2 = max(0, min(size.width, max(start.x, current.x)))
    let y2 = max(0, min(size.height, max(start.y, current.y)))
    return CGRect(x: x1, y: y1, width: x2 - x1, height: y2 - y1)
  }
}
