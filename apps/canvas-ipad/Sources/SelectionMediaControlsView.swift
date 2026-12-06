import SwiftUI

/// Compact non-destructive crop & photo frame controls for `NodeKind::Media` selections on iPad.
struct SelectionMediaControlsView: View {
  @Environment(CanvasTooltipCoordinator.self) private var tooltipCoordinator: CanvasTooltipCoordinator?

  let mediaStyle: CanvasMediaStyle
  let canCrop: Bool
  let onSetMediaFrame: (String) -> Void
  let onSetMediaCropping: (Bool) -> Void
  let onResetMediaCrop: () -> Void

  private var hasCrop: Bool { mediaStyle.is_cropped != false }

  var body: some View {
    HStack(spacing: 4) {
      if canCrop {
        let label = CanvasCopy.text(mediaStyle.is_cropping ? "media_style.done_cropping" : "media_style.crop")
        controlButton(icon: .crop, active: mediaStyle.is_cropping, label: label, id: "selection-media-crop") {
          onSetMediaCropping(!mediaStyle.is_cropping)
        }
      }
      if hasCrop {
        controlButton(icon: .rotateCcw, active: false, label: CanvasCopy.text("media_style.reset_crop"), id: "selection-media-crop-reset") {
          onResetMediaCrop()
        }
      }
      if canCrop || hasCrop {
        Divider().frame(height: 18)
      }
      frameButton("none", icon: .ban, copyId: "media_style.frame_none")
      frameButton("subtle", icon: .square, copyId: "media_style.frame_subtle")
      frameButton("photo", icon: .photoFrame, copyId: "media_style.frame_photo")
    }
  }

  private func frameButton(_ id: String, icon: ContextIconName, copyId: String) -> some View {
    controlButton(icon: icon, active: mediaStyle.frame == id, label: CanvasCopy.text(copyId), id: "selection-media-frame-\(id)") {
      onSetMediaFrame(id)
    }
  }

  private func controlButton(icon: ContextIconName, active: Bool, label: String, id: String, action: @escaping () -> Void) -> some View {
    Button {
      tooltipCoordinator?.dismiss()
      action()
    } label: {
      ContextIcon(icon, size: 15)
    }
    .buttonStyle(ConcentricBarButtonStyle(active: active))
    .accessibilityLabel(label)
    .accessibilityIdentifier(id)
    .canvasHoverTooltip(id: "selection.\(id)", label: label, placement: .top)
  }
}
