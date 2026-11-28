import SwiftUI

/// Unified floating selection bar driven by Rust's `SelectionOverlayView`.
/// Shows typography controls for cards/loose text, color/width for ink, and universal Duplicate/Z-order/Delete for any selection.
struct SelectionBarView: View {
  let hasSelection: Bool
  let selectedCount: Int
  let isEditing: Bool
  let canGroup: Bool
  let canUngroup: Bool
  let textStyle: CanvasCardStyle?
  let inkStyle: CanvasInkStyle?
  let sectionStyle: CanvasSectionStyle?
  let connectorStyle: CanvasConnectorStyle?
  let colors: [OklchColor]
  let onSetFont: (String) -> Void
  let onSetAlign: (String) -> Void
  let onAdjustSize: (Double) -> Void
  let onToggleChrome: () -> Void
  let onSetInkColor: (OklchColor) -> Void
  let onAdjustInkWidth: (Float) -> Void
  let onSetSectionFill: (OklchColor) -> Void
  let onSetConnectorColor: (OklchColor) -> Void
  let onAdjustConnectorWidth: (Float) -> Void
  let onCycleConnectorCaps: () -> Void
  let onEditConnectorLabel: () -> Void
  let onRunAction: (String) -> Void

  private let voices: [(id: String, label: String)] = [
    ("serif", "Serif"),
    ("sans", "Sans"),
    ("rounded", "Allo"),
    ("sketch", "Comic"),
    ("mono", "Mono"),
  ]

  var body: some View {
    ViewThatFits(in: .horizontal) {
      barContent
      ScrollView(.horizontal, showsIndicators: false) {
        barContent
      }
    }
  }

  private var barContent: some View {
    FloatingBar {
      if let style = textStyle {
        textSection(style: style)
      }

      if let ink = inkStyle {
        if textStyle != nil {
          Divider().frame(height: 18)
        }
        inkSection(ink: ink)
      }

      if let sec = sectionStyle {
        if textStyle != nil || inkStyle != nil {
          Divider().frame(height: 18)
        }
        sectionFillSection(section: sec)
      }

      if let conn = connectorStyle {
        if textStyle != nil || inkStyle != nil || sectionStyle != nil {
          Divider().frame(height: 18)
        }
        connectorSection(connector: conn)
      }

      if !isEditing && hasSelection {
        if selectedCount >= 2 {
          if textStyle != nil || inkStyle != nil || sectionStyle != nil || connectorStyle != nil {
            Divider().frame(height: 18)
          }
          SelectionAlignControlsView(selectedCount: selectedCount, onRunAction: onRunAction)
        }
        if textStyle != nil || inkStyle != nil || sectionStyle != nil || connectorStyle != nil || selectedCount >= 2 {
          Divider().frame(height: 18)
        }
        universalActionsSection
      }
    }
  }

  @ViewBuilder
  private func textSection(style: CanvasCardStyle) -> some View {
    ForEach(voices, id: \.id) { voice in
      Button {
        onSetFont(voice.id)
      } label: {
        Text(voice.label)
          .font(CanvasFonts.swiftUIFont(voice: voice.id, size: 15))
      }
      .buttonStyle(ConcentricBarButtonStyle(active: style.font == voice.id))
    }

    Divider().frame(height: 18)

    Button {
      onAdjustSize(-2.0)
    } label: {
      Image(systemName: "minus")
        .font(.body.weight(.medium))
    }
    .buttonStyle(ConcentricBarButtonStyle(active: false))

    Text("\(Int(style.base_font_size.rounded()))")
      .font(.subheadline.weight(.medium).monospacedDigit())
      .foregroundStyle(.secondary)
      .frame(minWidth: 28)

    Button {
      onAdjustSize(2.0)
    } label: {
      Image(systemName: "plus")
        .font(.body.weight(.medium))
    }
    .buttonStyle(ConcentricBarButtonStyle(active: false))

    Divider().frame(height: 18)

    alignButton(current: style.align, align: "left", icon: "text.alignleft")
    alignButton(current: style.align, align: "center", icon: "text.aligncenter")
    alignButton(current: style.align, align: "right", icon: "text.alignright")

    Divider().frame(height: 18)

    Button {
      onToggleChrome()
    } label: {
      HStack(spacing: 5) {
        Image(systemName: style.chrome == "loose" ? "square" : "textformat")
          .font(.body.weight(.medium))
        Text(style.chrome == "loose" ? "Card" : "Loose")
          .font(.subheadline.weight(.medium))
      }
    }
    .buttonStyle(ConcentricBarButtonStyle(active: false))
  }

  @ViewBuilder
  private func inkSection(ink: CanvasInkStyle) -> some View {
    HStack(spacing: 6) {
      ForEach(Array(colors.enumerated()), id: \.offset) { _, swatch in
        let isMatch = sameColor(swatch, ink.color)
        Button {
          onSetInkColor(swatch)
        } label: {
          Circle()
            .fill(swatch.swiftUIColor)
            .frame(width: 22, height: 22)
            .overlay(
              Circle()
                .strokeBorder(Color.primary.opacity(isMatch ? 0.9 : 0.18), lineWidth: isMatch ? 2 : 1)
            )
            .padding(4)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Recolor ink")
      }
    }
    .padding(.horizontal, 4)

    Button {
      onAdjustInkWidth(-1.0)
    } label: {
      Image(systemName: "minus")
        .font(.body.weight(.medium))
    }
    .buttonStyle(ConcentricBarButtonStyle(active: false))

    Text("\(Int(ink.base_width.rounded()))")
      .font(.subheadline.weight(.medium).monospacedDigit())
      .foregroundStyle(.secondary)
      .frame(minWidth: 24)

    Button {
      onAdjustInkWidth(1.0)
    } label: {
      Image(systemName: "plus")
        .font(.body.weight(.medium))
    }
    .buttonStyle(ConcentricBarButtonStyle(active: false))
  }

  @ViewBuilder
  private func sectionFillSection(section: CanvasSectionStyle) -> some View {
    HStack(spacing: 6) {
      ForEach(Array(colors.enumerated()), id: \.offset) { _, swatch in
        let isMatch = sameColor(swatch, section.fill)
        Button {
          onSetSectionFill(swatch)
        } label: {
          Circle()
            .fill(swatch.swiftUIColor)
            .frame(width: 22, height: 22)
            .overlay(
              Circle()
                .strokeBorder(Color.primary.opacity(isMatch ? 0.9 : 0.18), lineWidth: isMatch ? 2 : 1)
            )
            .padding(4)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Change section tint")
      }
    }
    .padding(.horizontal, 4)
  }

  @ViewBuilder
  private func connectorSection(connector: CanvasConnectorStyle) -> some View {
    HStack(spacing: 6) {
      ForEach(Array(colors.enumerated()), id: \.offset) { _, swatch in
        let isMatch = sameColor(swatch, connector.color)
        Button {
          onSetConnectorColor(swatch)
        } label: {
          Circle()
            .fill(swatch.swiftUIColor)
            .frame(width: 22, height: 22)
            .overlay(
              Circle()
                .strokeBorder(Color.primary.opacity(isMatch ? 0.9 : 0.18), lineWidth: isMatch ? 2 : 1)
            )
            .padding(4)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Recolor connector")
      }
    }
    .padding(.horizontal, 4)

    Button {
      onAdjustConnectorWidth(-1.0)
    } label: {
      Image(systemName: "minus")
        .font(.body.weight(.medium))
    }
    .buttonStyle(ConcentricBarButtonStyle(active: false))

    Text("\(Int(connector.width.rounded()))")
      .font(.subheadline.weight(.medium).monospacedDigit())
      .foregroundStyle(.secondary)
      .frame(minWidth: 24)

    Button {
      onAdjustConnectorWidth(1.0)
    } label: {
      Image(systemName: "plus")
        .font(.body.weight(.medium))
    }
    .buttonStyle(ConcentricBarButtonStyle(active: false))

    Button {
      onCycleConnectorCaps()
    } label: {
      let icon =
        connector.start_cap == "arrow" && connector.end_cap == "arrow"
        ? "arrow.left.and.right"
        : (connector.end_cap == "arrow" ? "arrow.right" : "minus")
      Image(systemName: icon)
        .font(.body.weight(.medium))
    }
    .buttonStyle(ConcentricBarButtonStyle(active: false))
    .accessibilityLabel("Toggle connector arrows")

    Button {
      onEditConnectorLabel()
    } label: {
      Image(systemName: "tag")
        .font(.body.weight(.medium))
    }
    .buttonStyle(ConcentricBarButtonStyle(active: false))
    .accessibilityLabel("Edit Connector Label")
  }

  @ViewBuilder
  private var universalActionsSection: some View {
    if canGroup {
      Button {
        onRunAction("arrange.group")
      } label: {
        Image(systemName: "square.on.square.dashed")
          .font(.body.weight(.medium))
      }
      .buttonStyle(ConcentricBarButtonStyle(active: false))
      .accessibilityLabel("Group Selection")
    }

    if canUngroup {
      Button {
        onRunAction("arrange.ungroup")
      } label: {
        Image(systemName: "rectangle.on.rectangle.slash")
          .font(.body.weight(.medium))
      }
      .buttonStyle(ConcentricBarButtonStyle(active: false))
      .accessibilityLabel("Ungroup Selection")
    }

    Button {
      onRunAction("edit.duplicate_selection")
    } label: {
      Image(systemName: "plus.square.on.square")
        .font(.body.weight(.medium))
    }
    .buttonStyle(ConcentricBarButtonStyle(active: false))
    .accessibilityLabel("Duplicate")

    Button {
      onRunAction("arrange.bring_forward")
    } label: {
      Image(systemName: "square.2.layers.3d.top.filled")
        .font(.body.weight(.medium))
    }
    .buttonStyle(ConcentricBarButtonStyle(active: false))
    .accessibilityLabel("Bring to Front")

    Button {
      onRunAction("arrange.send_backward")
    } label: {
      Image(systemName: "square.2.layers.3d.bottom.filled")
        .font(.body.weight(.medium))
    }
    .buttonStyle(ConcentricBarButtonStyle(active: false))
    .accessibilityLabel("Send to Back")

    Button {
      onRunAction("edit.delete_selection")
    } label: {
      Image(systemName: "trash")
        .font(.body.weight(.medium))
        .foregroundStyle(.red)
    }
    .buttonStyle(ConcentricBarButtonStyle(active: false))
    .accessibilityLabel("Delete")
  }

  private func alignButton(current: String, align: String, icon: String) -> some View {
    Button {
      onSetAlign(align)
    } label: {
      Image(systemName: icon)
        .font(.body.weight(.medium))
    }
    .buttonStyle(ConcentricBarButtonStyle(active: current == align))
  }

  private func sameColor(_ a: OklchColor, _ b: OklchColor) -> Bool {
    abs(a.l - b.l) < 0.03 && abs(a.c - b.c) < 0.03 && abs(a.h - b.h) < 5
  }
}
