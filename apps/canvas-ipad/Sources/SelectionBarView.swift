import SwiftUI

/// Unified floating selection bar driven by Rust's `SelectionOverlayView`.
/// Shows typography controls for cards/loose text, color/width for ink, and universal Duplicate/Z-order/Delete for any selection.
struct SelectionBarView: View {
  @Environment(ReviewStore.self) private var review: ReviewStore?

  let hasSelection: Bool
  let selectedCount: Int
  let isEditing: Bool
  let canGroup: Bool
  let canUngroup: Bool
  let textStyle: CanvasTextStyle?
  let inkStyle: CanvasInkStyle?
  let sectionStyle: CanvasSectionStyle?
  let connectorStyle: CanvasConnectorStyle?
  let colors: [OklchColor]
  let onSetFont: (String) -> Void
  let onSetAlign: (String) -> Void
  let onSetTextSizing: (String) -> Void
  let onSetTextSize: (Double) -> Void
  let onAdjustSize: (Double) -> Void
  let onSetInkColor: (OklchColor) -> Void
  let onAdjustInkWidth: (Float) -> Void
  let onSetSectionFill: (OklchColor) -> Void
  let onSetConnectorColor: (OklchColor) -> Void
  let onAdjustConnectorWidth: (Float) -> Void
  let onSetConnectorCaps: (String, String) -> Void
  let onEditConnectorLabel: () -> Void
  let onRunAction: (String) -> Void

  private let voices: [(id: String, label: String)] = [
    ("sans", "Sans"),
    ("serif", "Serif"),
    ("mono", "Mono"),
    ("sketch", "Comic"),
    ("rounded", "Rounded"),
  ]

  /// Canonical text size presets matching Rust `canvas_engine::TEXT_SIZE_PRESETS`.
  private static let textSizePresets: [(id: String, copyId: String, fallback: String, sizePx: Double)] = [
    ("caption", "text_size.preset_caption", "Caption", 12),
    ("body", "text_size.preset_body", "Body", 16),
    ("subheading", "text_size.preset_subheading", "Subheading", 20),
    ("heading", "text_size.preset_heading", "Heading", 28),
    ("display", "text_size.preset_display", "Display", 40),
  ]

  var body: some View {
    ViewThatFits(in: .horizontal) {
      barContent
      ScrollView(.horizontal, showsIndicators: false) {
        barContent
      }
      .fixedSize(horizontal: false, vertical: true)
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
  private func textSection(style: CanvasTextStyle) -> some View {
    ForEach(voices, id: \.id) { voice in
      Button {
        onSetFont(voice.id)
      } label: {
        BaselineAlignedVoiceLabel(voice: voice.id, label: voice.label)
      }
      .buttonStyle(ConcentricBarButtonStyle(active: style.font == voice.id))
      .accessibilityAddTraits(style.font == voice.id ? .isSelected : [])
    }

    Divider().frame(height: 18)

    Button {
      onAdjustSize(-2.0)
    } label: {
      Image(systemName: "minus")
        .font(.body.weight(.medium))
    }
    .buttonStyle(ConcentricBarButtonStyle(active: false))

    textSizePresetMenu(size: style.base_font_size)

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

    sizingButton(
      current: style.sizing,
      sizing: "auto_width",
      icon: "arrow.left.and.right",
      copyId: "text_sizing.auto_width",
      fallback: "Auto width"
    )
    sizingButton(
      current: style.sizing,
      sizing: "auto_height",
      icon: "arrow.up.and.down",
      copyId: "text_sizing.auto_height",
      fallback: "Auto height"
    )
    sizingButton(
      current: style.sizing,
      sizing: "fixed",
      icon: "viewfinder",
      copyId: "text_sizing.fixed",
      fallback: "Fixed size"
    )
  }

  @ViewBuilder
  private func inkSection(ink: CanvasInkStyle) -> some View {
    HStack(spacing: 4) {
      ForEach(Array(colors.enumerated()), id: \.offset) { _, swatch in
        swatchButton(
          swatch: swatch,
          isMatch: sameColor(swatch, ink.color),
          accessibilityLabel: "Recolor ink"
        ) {
          onSetInkColor(swatch)
        }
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

    Text(mixedNumberLabel(ink.base_width.map(Double.init)))
      .font(.subheadline.weight(.medium).monospacedDigit())
      .opticalCapTrim(textStyle: .subheadline, weight: .medium)
      .foregroundStyle(.secondary)
      .frame(minWidth: 24)
      .padding(.horizontal, 2)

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
    HStack(spacing: 4) {
      ForEach(Array(colors.enumerated()), id: \.offset) { _, swatch in
        swatchButton(
          swatch: swatch,
          isMatch: sameColor(swatch, section.fill, tolL: 0.04, tolC: 0.04, tolH: 8),
          accessibilityLabel: "Change section tint"
        ) {
          onSetSectionFill(swatch)
        }
      }
    }
    .padding(.horizontal, 4)
  }

  @ViewBuilder
  private func connectorSection(connector: CanvasConnectorStyle) -> some View {
    let activeCaps = connectorCapPreset(connector)
    HStack(spacing: 4) {
      ForEach(Array(colors.enumerated()), id: \.offset) { _, swatch in
        swatchButton(
          swatch: swatch,
          isMatch: sameColor(swatch, connector.color, tolL: 0.04, tolC: 0.04, tolH: 8),
          accessibilityLabel: "Recolor connector"
        ) {
          onSetConnectorColor(swatch)
        }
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

    Text(mixedNumberLabel(connector.width.map(Double.init)))
      .font(.subheadline.weight(.medium).monospacedDigit())
      .opticalCapTrim(textStyle: .subheadline, weight: .medium)
      .foregroundStyle(.secondary)
      .frame(minWidth: 24)
      .padding(.horizontal, 2)

    Button {
      onAdjustConnectorWidth(1.0)
    } label: {
      Image(systemName: "plus")
        .font(.body.weight(.medium))
    }
    .buttonStyle(ConcentricBarButtonStyle(active: false))

    Divider().frame(height: 18)

    connectorCapButton(
      active: activeCaps == "none",
      icon: "minus",
      label: "No arrows",
      startCap: "none",
      endCap: "none"
    )
    connectorCapButton(
      active: activeCaps == "end",
      icon: "arrow.right",
      label: "End arrow",
      startCap: "none",
      endCap: "arrow"
    )
    connectorCapButton(
      active: activeCaps == "both",
      icon: "arrow.left.and.right",
      label: "Both arrows",
      startCap: "arrow",
      endCap: "arrow"
    )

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

  private func swatchButton(
    swatch: OklchColor,
    isMatch: Bool,
    accessibilityLabel: String,
    action: @escaping () -> Void
  ) -> some View {
    Button(action: action) {
      ZStack {
        if isMatch {
          Circle()
            .strokeBorder(Color.primary, lineWidth: 2)
            .frame(width: 26, height: 26)
        }
        Circle()
          .fill(swatch.swiftUIColor)
          .overlay(Circle().strokeBorder(Color.primary.opacity(0.18), lineWidth: 0.75))
          .frame(width: 19, height: 19)
      }
      .frame(width: 32, height: 32)
      .contentShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
    }
    .buttonStyle(.plain)
    .accessibilityLabel(accessibilityLabel)
    .accessibilityAddTraits(isMatch ? .isSelected : [])
  }

  private func textSizePresetMenu(size: Double?) -> some View {
    let menuLabel = review?.entry(id: "text_size.presets_label")?.template ?? "Text size"
    let readout = mixedNumberLabel(size)
    return Menu {
      ForEach(Self.textSizePresets, id: \.id) { preset in
        let label = review?.entry(id: preset.copyId)?.template ?? preset.fallback
        let active = size.map { abs($0 - preset.sizePx) < 0.5 } ?? false
        Button {
          onSetTextSize(preset.sizePx)
        } label: {
          if active {
            Label("\(label) (\(Int(preset.sizePx)))", systemImage: "checkmark")
          } else {
            Text("\(label) (\(Int(preset.sizePx)))")
          }
        }
      }
    } label: {
      Text(readout)
        .font(.subheadline.weight(.medium).monospacedDigit())
        .opticalCapTrim(textStyle: .subheadline, weight: .medium)
        .foregroundStyle(.primary)
        .frame(minWidth: 32, minHeight: 36)
        .padding(.horizontal, 4)
        .contentShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
    }
    .buttonStyle(.plain)
    .accessibilityLabel(menuLabel)
    .accessibilityValue(readout)
    .canvasHoverTooltip(
      id: "selection.text_size",
      label: menuLabel,
      placement: .top
    )
  }

  private func alignButton(current: String?, align: String, icon: String) -> some View {
    Button {
      onSetAlign(align)
    } label: {
      Image(systemName: icon)
        .font(.body.weight(.medium))
    }
    .buttonStyle(ConcentricBarButtonStyle(active: current == align))
    .accessibilityAddTraits(current == align ? .isSelected : [])
  }

  private func sizingButton(
    current: String?,
    sizing: String,
    icon: String,
    copyId: String,
    fallback: String
  ) -> some View {
    let label = review?.entry(id: copyId)?.template ?? fallback
    let active = current == sizing
    return Button {
      onSetTextSizing(sizing)
    } label: {
      Image(systemName: icon)
        .font(.body.weight(.medium))
    }
    .buttonStyle(ConcentricBarButtonStyle(active: active))
    .accessibilityLabel(label)
    .accessibilityAddTraits(active ? .isSelected : [])
    .canvasHoverTooltip(
      id: "selection.sizing.\(sizing)",
      label: label,
      placement: .top
    )
  }

  private func connectorCapButton(
    active: Bool,
    icon: String,
    label: String,
    startCap: String,
    endCap: String
  ) -> some View {
    Button {
      onSetConnectorCaps(startCap, endCap)
    } label: {
      Image(systemName: icon)
        .font(.body.weight(.medium))
    }
    .buttonStyle(ConcentricBarButtonStyle(active: active))
    .accessibilityLabel(label)
    .accessibilityAddTraits(active ? .isSelected : [])
  }

  private func mixedNumberLabel(_ value: Double?) -> String {
    guard let value else { return "Mixed" }
    return "\(Int(value.rounded()))"
  }

  private func connectorCapPreset(_ connector: CanvasConnectorStyle) -> String? {
    guard let start = connector.start_cap, let end = connector.end_cap else { return nil }
    if start == "arrow" && end == "arrow" { return "both" }
    if start == "none" && end == "arrow" { return "end" }
    if start == "none" && end == "none" { return "none" }
    return nil
  }

  private func sameColor(
    _ a: OklchColor,
    _ b: OklchColor?,
    tolL: Float = 0.03,
    tolC: Float = 0.03,
    tolH: Float = 5
  ) -> Bool {
    guard let b else { return false }
    guard abs(a.l - b.l) < tolL && abs(a.c - b.c) < tolC else { return false }
    if max(a.c, b.c) < 0.005 { return true }
    let raw = abs(a.h - b.h).truncatingRemainder(dividingBy: 360)
    let wrapped = min(raw, 360 - raw)
    return wrapped < tolH
  }
}
