import GameController
import PhotosUI
import SwiftUI
import UIKit

/// Multi-screenshot and area-video attachment controls, thumbnail strip, and per-shot inline annotator.
struct ReviewAttachmentsSection: View {
  @Environment(ReviewStore.self) private var review

  let isTitleFocused: Bool

  @State private var pickedPhotos: [PhotosPickerItem] = []
  @State private var hasClipboardImage: Bool = UIPasteboard.general.hasImages

  private var count: Int {
    review.pendingAttachments.count
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      if !review.pendingAttachments.isEmpty {
        ReviewShotStripView(
          attachments: review.pendingAttachments,
          activeId: review.activeAttachment?.id,
          hasClipboardImage: hasClipboardImage,
          onSelect: { review.selectAttachment($0) },
          onRemove: { review.removeAttachment($0) },
          onAdd: { review.beginCaptureFromSheet(videoMode: false) }
        )
      }

      if let active = review.activeAttachment {
        ActiveAttachmentPreviewCard(
          attachment: active,
          onUpdateAnnotations: { boxes, mode in
            review.updateAttachmentAnnotations(id: active.id, boxes: boxes, mode: mode)
          },
          onExpand: {
            review.beginAnnotateFromSheet(attachmentId: active.id)
          },
          onRetake: {
            review.beginCaptureFromSheet(videoMode: active.isVideo, replaceAttachmentId: active.id)
          },
          onRemove: {
            review.removeAttachment(active.id)
          }
        )
      }

      actionBar
    }
    .background {
      if !isTitleFocused && hasClipboardImage {
        Button("") {
          _ = review.pasteImagesFromClipboard()
        }
        .keyboardShortcut("v", modifiers: .command)
        .opacity(0)
        .frame(width: 0, height: 0)
        .accessibilityHidden(true)
      }
    }
    .onAppear {
      refreshClipboardState()
    }
    .onReceive(NotificationCenter.default.publisher(for: UIPasteboard.changedNotification)) { _ in
      refreshClipboardState()
    }
    .onReceive(NotificationCenter.default.publisher(for: UIApplication.didBecomeActiveNotification)) { _ in
      refreshClipboardState()
    }
    .onChange(of: pickedPhotos) { _, items in
      guard !items.isEmpty else { return }
      pickedPhotos = []
      Task { @MainActor in
        for item in items {
          if let data = try? await item.loadTransferable(type: Data.self), !data.isEmpty {
            let ext = ReviewAttachmentFormatting.detectImageExt(data)
            review.appendImage(data: data, ext: ext)
          }
        }
      }
    }
  }

  private var actionBar: some View {
    ScrollView(.horizontal, showsIndicators: false) {
      HStack(spacing: 8) {
        Button {
          review.beginCaptureFromSheet(videoMode: false)
        } label: {
          HStack(spacing: 5) {
            ContextIcon(.scan, size: 15)
            Text(count > 0 ? "Add Region" : "Region")
          }
            .font(.subheadline.weight(.medium))
            .frame(minHeight: 28)
        }
        .buttonStyle(.bordered)

        Button {
          review.captureQuickCanvasShotFromSheet()
        } label: {
          HStack(spacing: 5) {
            ContextIcon(count > 0 ? .images : .camera, size: 15)
            Text(count > 0 ? "Add Shot" : "Shot")
          }
            .font(.subheadline.weight(.medium))
            .frame(minHeight: 28)
        }
        .buttonStyle(.bordered)

        Button {
          review.beginCaptureFromSheet(videoMode: true)
        } label: {
          HStack(spacing: 5) {
            ContextIcon(.video, size: 15)
            CopyText(id: "dev.capture.video", fallback: "Video", textStyle: .subheadline)
          }
            .font(.subheadline.weight(.medium))
            .frame(minHeight: 28)
        }
        .buttonStyle(.bordered)

        if hasClipboardImage {
          Button {
            _ = review.pasteImagesFromClipboard()
          } label: {
            HStack(spacing: 5) {
              ContextIcon(.clipboard, size: 15)
              CopyText(id: "dev.shot.paste", fallback: "Paste", textStyle: .subheadline)
            }
              .font(.subheadline.weight(.medium))
              .frame(minHeight: 28)
          }
          .buttonStyle(.bordered)
        }

        PhotosPicker(selection: $pickedPhotos, maxSelectionCount: 10, matching: .images) {
          HStack(spacing: 5) {
            ContextIcon(.image, size: 15)
            CopyText(id: "dev.shot.photo", fallback: "Photo", textStyle: .subheadline)
          }
            .font(.subheadline.weight(.medium))
            .frame(minHeight: 28)
        }
        .buttonStyle(.bordered)
      }
      .padding(.vertical, 2)
    }
  }

  private func refreshClipboardState() {
    hasClipboardImage = UIPasteboard.general.hasImages
  }
}

/// Compact horizontal strip of attached screenshots/videos with a trailing `+ Add` tile.
private struct ReviewShotStripView: View {
  let attachments: [PendingReviewAttachment]
  let activeId: UUID?
  let hasClipboardImage: Bool
  let onSelect: (UUID) -> Void
  let onRemove: (UUID) -> Void
  let onAdd: () -> Void

  private let gold = Color(red: 251.0 / 255.0, green: 191.0 / 255.0, blue: 36.0 / 255.0)

  private var hintText: String {
    if GCKeyboard.coalesced != nil && hasClipboardImage {
      return "Paste ⌘V or add more"
    }
    return "Tap to annotate or add more"
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      HStack {
        Text("\(attachments.count) attached")
          .font(.caption.weight(.semibold).monospacedDigit())
          .foregroundStyle(.primary)
        Spacer()
        Text(hintText)
          .font(.caption)
          .foregroundStyle(.secondary)
      }

      ScrollViewReader { proxy in
        ScrollView(.horizontal, showsIndicators: false) {
          HStack(spacing: 8) {
            ForEach(Array(attachments.enumerated()), id: \.element.id) { index, attachment in
              let isActive = attachment.id == activeId
              thumbnailTile(attachment: attachment, index: index, isActive: isActive)
                .id(attachment.id)
            }

            Button {
              onAdd()
            } label: {
              VStack(spacing: 3) {
                ContextIcon(.plus, size: 15, strokeWidth: 2.25)
                CopyText(id: "dev.shot.add", fallback: "Add", textStyle: .caption2)
              }
              .foregroundStyle(.primary)
              .frame(width: 72, height: 56)
              .background(
                Color.primary.opacity(0.04),
                in: RoundedRectangle(cornerRadius: 8, style: .continuous)
              )
              .overlay(
                RoundedRectangle(cornerRadius: 8, style: .continuous)
                  .strokeBorder(
                    Color.primary.opacity(0.28),
                    style: StrokeStyle(lineWidth: 1.25, dash: [4, 3])
                  )
              )
            }
            .buttonStyle(.plain)
            .id("add-attachment-tile")
            .accessibilityLabel("Add another screenshot or video")
          }
          .padding(.vertical, 2)
          .padding(.horizontal, 1)
        }
        .onChange(of: attachments.count) { _, _ in
          withAnimation(.easeOut(duration: 0.2)) {
            proxy.scrollTo("add-attachment-tile", anchor: .trailing)
          }
        }
      }
    }
  }

  private func thumbnailTile(attachment: PendingReviewAttachment, index: Int, isActive: Bool) -> some View {
    ZStack(alignment: .topTrailing) {
      Button {
        onSelect(attachment.id)
      } label: {
        ZStack(alignment: .bottomLeading) {
          thumbnailVisual(for: attachment)
            .frame(width: 86, height: 56)
            .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))

          HStack(spacing: 3) {
            Text("\(index + 1)")
              .font(.system(size: 10, weight: .semibold).monospacedDigit())
            if !attachment.boxes.isEmpty {
              Circle()
                .fill(gold)
                .frame(width: 5, height: 5)
            }
          }
          .foregroundStyle(.white)
          .padding(.horizontal, 5)
          .padding(.vertical, 2)
          .background(Color.black.opacity(0.75), in: RoundedRectangle(cornerRadius: 4, style: .continuous))
          .padding(4)
        }
        .overlay(
          RoundedRectangle(cornerRadius: 8, style: .continuous)
            .strokeBorder(
              isActive ? Color.primary : Color.primary.opacity(0.18),
              lineWidth: isActive ? 2 : 1
            )
        )
      }
      .buttonStyle(.plain)
      .accessibilityLabel("Select attachment \(index + 1)")

      Button {
        onRemove(attachment.id)
      } label: {
        ContextIcon(.x, size: 10, strokeWidth: 2.5)
          .foregroundStyle(.white)
          .frame(width: 18, height: 18)
          .background(Color.black.opacity(0.78), in: Circle())
          .padding(3)
      }
      .buttonStyle(.plain)
      .accessibilityLabel("Remove attachment \(index + 1)")
    }
  }

  @ViewBuilder
  private func thumbnailVisual(for attachment: PendingReviewAttachment) -> some View {
    if attachment.isVideo {
      ZStack {
        if let thumbData = attachment.videoThumbnailData, let thumbImg = UIImage(data: thumbData) {
          Image(uiImage: thumbImg)
            .resizable()
            .aspectRatio(contentMode: .fill)
          Color.black.opacity(0.32)
        } else {
          Color.primary.opacity(0.10)
        }
        VStack(spacing: 2) {
          ContextIcon(.video, size: 14, strokeWidth: 2.25)
            .foregroundStyle(attachment.videoThumbnailData != nil ? Color.white : Color.red)
          if let secs = attachment.videoDurationSeconds {
            Text(ReviewAttachmentFormatting.formatDuration(secs))
              .font(.system(size: 10, weight: .medium).monospacedDigit())
              .foregroundStyle(attachment.videoThumbnailData != nil ? Color.white : Color.secondary)
          }
        }
      }
    } else if let img = UIImage(data: attachment.data) {
      Image(uiImage: img)
        .resizable()
        .aspectRatio(contentMode: .fill)
    } else {
      Color.primary.opacity(0.08)
    }
  }
}
