import SwiftUI

/// Multi-select Align and Distribute controls for `SelectionBarView`, using Concentric Geometry and SF Symbols.
struct SelectionAlignControlsView: View {
  @Environment(CanvasTooltipCoordinator.self) private var tooltipCoordinator: CanvasTooltipCoordinator?

  let selectedCount: Int
  var isEnabled: Bool = true
  let onRunAction: (String) -> Void

  var body: some View {
    HStack(spacing: 4) {
      alignButton("align.horizontal.left", label: "Align Left", action: "arrange.align_left")
      alignButton("align.horizontal.center", label: "Align Horizontal Centers", action: "arrange.align_center")
      alignButton("align.horizontal.right", label: "Align Right", action: "arrange.align_right")
      alignButton("align.vertical.top", label: "Align Top", action: "arrange.align_top")
      alignButton("align.vertical.center", label: "Align Vertical Centers", action: "arrange.align_middle")
      alignButton("align.vertical.bottom", label: "Align Bottom", action: "arrange.align_bottom")

      Button {
        tooltipCoordinator?.dismiss()
        onRunAction("arrange.distribute_horizontal")
      } label: {
        Image(systemName: "rectangle.split.3x1")
          .font(.body.weight(.medium))
      }
      .buttonStyle(ConcentricBarButtonStyle(active: false))
      .disabled(!isEnabled || selectedCount < 3)
      .opacity(selectedCount < 3 ? 0.38 : 1.0)
      .accessibilityLabel("Distribute Horizontally")
      .accessibilityIdentifier("selection-arrange-distribute-horizontal")
      .canvasHoverTooltip(
        id: "selection.arrange.distribute_horizontal",
        label: "Distribute Horizontally",
        placement: .top,
        enabled: isEnabled && selectedCount >= 3
      )

      Button {
        tooltipCoordinator?.dismiss()
        onRunAction("arrange.distribute_vertical")
      } label: {
        Image(systemName: "rectangle.split.1x3")
          .font(.body.weight(.medium))
      }
      .buttonStyle(ConcentricBarButtonStyle(active: false))
      .disabled(!isEnabled || selectedCount < 3)
      .opacity(selectedCount < 3 ? 0.38 : 1.0)
      .accessibilityLabel("Distribute Vertically")
      .accessibilityIdentifier("selection-arrange-distribute-vertical")
      .canvasHoverTooltip(
        id: "selection.arrange.distribute_vertical",
        label: "Distribute Vertically",
        placement: .top,
        enabled: isEnabled && selectedCount >= 3
      )
    }
  }

  private func alignButton(_ symbol: String, label: String, action: String) -> some View {
    Button {
      tooltipCoordinator?.dismiss()
      onRunAction(action)
    } label: {
      Image(systemName: symbol)
        .font(.body.weight(.medium))
    }
    .buttonStyle(ConcentricBarButtonStyle(active: false))
    .accessibilityLabel(label)
    .accessibilityIdentifier(
      "selection-arrange-\(action.replacingOccurrences(of: "arrange.", with: "").replacingOccurrences(of: "_", with: "-"))"
    )
    .canvasHoverTooltip(
      id: "selection.\(action)",
      label: label,
      placement: .top,
      enabled: isEnabled
    )
  }
}
