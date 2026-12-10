import SwiftUI

/// Compact Small / Big layout size controls for `NodeKind::LinkUnfurl` selections on iPad.
struct SelectionLinkUnfurlControlsView: View {
  @Environment(CanvasTooltipCoordinator.self) private var tooltipCoordinator: CanvasTooltipCoordinator?

  let linkUnfurlStyle: CanvasLinkUnfurlStyle
  let onSetSize: (String) -> Void

  var body: some View {
    HStack(spacing: 4) {
      sizeButton("small", copyId: "link_unfurl.size_small", fallback: "Small", tooltipId: "link_unfurl.size_small_tooltip")
      sizeButton("big", copyId: "link_unfurl.size_big", fallback: "Big", tooltipId: "link_unfurl.size_big_tooltip")
    }
  }

  private func sizeButton(_ id: String, copyId: String, fallback: String, tooltipId: String) -> some View {
    let active = linkUnfurlStyle.size == id
    let tooltip = CanvasCopy.text(tooltipId)
    return Button {
      tooltipCoordinator?.dismiss()
      onSetSize(id)
    } label: {
      CopyText(id: copyId, fallback: fallback, textStyle: .subheadline)
    }
    .buttonStyle(ConcentricBarButtonStyle(active: active))
    .accessibilityLabel(tooltip)
    .accessibilityAddTraits(active ? .isSelected : [])
    .accessibilityRemoveTraits(active ? [] : .isSelected)
    .accessibilityIdentifier("selection-link-unfurl-size-\(id)")
    .canvasHoverTooltip(id: "selection.link_unfurl.\(id)", label: tooltip, placement: .top)
  }
}
