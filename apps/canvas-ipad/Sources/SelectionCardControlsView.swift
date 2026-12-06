import SwiftUI

/// Compact card fill palette, geometric shape (`Rect`/`Ellipse`/`Diamond`), and outline controls for `SelectionBarView`.
struct SelectionCardControlsView: View {
  @Environment(\.colorScheme) private var colorScheme
  @Environment(CanvasTooltipCoordinator.self) private var tooltipCoordinator: CanvasTooltipCoordinator?

  let cardStyle: CanvasCardSurfaceStyle
  let colors: [OklchColor]
  let onSetCardFill: (OklchColor) -> Void
  let onSetCardShape: (String) -> Void
  let onSetCardStroke: (OklchColor?, Float) -> Void

  private var isDark: Bool { colorScheme == .dark }
  private var presets: [CanvasStyleSchema.CardFillPreset] { CanvasStyleSchema.shared.card_fill_presets ?? [] }

  private var isTransparent: Bool {
    guard let fill = cardStyle.fill else { return false }
    return fill.a <= 0.01
  }

  private var isDefaultNeutral: Bool {
    guard let fill = cardStyle.fill else { return false }
    return fill.a > 0.01 && fill.c < 0.01
  }

  private var hasOutline: Bool {
    guard let w = cardStyle.stroke_width, cardStyle.stroke_color != nil else { return false }
    return w > 0.01
  }

  private func isPresetActive(_ preset: CanvasStyleSchema.CardFillPreset) -> Bool {
    if preset.id == "none" { return isTransparent }
    if preset.id == "default" { return isDefaultNeutral }
    if isTransparent || isDefaultNeutral { return false }
    guard let cur = cardStyle.fill else { return false }
    let dL = abs(preset.light.l - cur.l)
    let dC = abs(preset.light.c - cur.c)
    let rawH = abs(preset.light.h - cur.h)
    let dH = min(rawH, 360 - rawH)
    return dL < 0.05 && dC < 0.04 && (max(preset.light.c, cur.c) < 0.02 || dH < 10)
  }

  var body: some View {
    HStack(spacing: 4) {
      ForEach(presets) { preset in
        if preset.id == "none" {
          Button {
            tooltipCoordinator?.dismiss()
            onSetCardFill(preset.light)
          } label: {
            ContextIcon(.ban, size: 15)
          }
          .buttonStyle(ConcentricBarButtonStyle(active: isTransparent))
          .accessibilityLabel("No fill")
          .accessibilityIdentifier("selection-card-fill-none")
          .canvasHoverTooltip(id: "selection.card_fill.none", label: "No fill", placement: .top)
        } else {
          let active = isPresetActive(preset)
          Button {
            tooltipCoordinator?.dismiss()
            onSetCardFill(preset.light)
          } label: {
            CeramicColorSwatch(color: isDark ? preset.dark : preset.light, selected: active, size: 19)
              .frame(width: 32, height: 32)
              .contentShape(RoundedRectangle(cornerRadius: DesignTokens.radiusPodControl, style: .continuous))
          }
          .buttonStyle(NativeTapButtonStyle())
          .accessibilityLabel("Card fill: \(preset.label)")
          .accessibilityIdentifier("selection-card-fill-\(preset.id)")
          .canvasHoverTooltip(id: "selection.card_fill.\(preset.id)", label: "Card fill: \(preset.label)", placement: .top)
        }
      }
    }
    .padding(.horizontal, 4)

    Divider().frame(height: 18)

    shapeButton(id: "rect", icon: .square, label: "Rectangle")
    shapeButton(id: "ellipse", icon: .circle, label: "Ellipse")
    shapeButton(id: "diamond", icon: .diamond, label: "Diamond")

    Divider().frame(height: 18)

    Button {
      tooltipCoordinator?.dismiss()
      if hasOutline {
        onSetCardStroke(nil, 0)
      } else {
        let accent = colors.first ?? OklchColor(l: 0.62, c: 0.19, h: 255, a: 1)
        onSetCardStroke(OklchColor(l: accent.l, c: accent.c, h: accent.h, a: 1), 2.5)
      }
    } label: {
      ContextIcon(.scan, size: 15)
    }
    .buttonStyle(ConcentricBarButtonStyle(active: hasOutline))
    .accessibilityLabel(hasOutline ? "Remove outline" : "Add outline")
    .accessibilityIdentifier("selection-card-outline-toggle")
    .canvasHoverTooltip(
      id: "selection.card_outline.toggle",
      label: hasOutline ? "Remove outline" : "Add outline",
      placement: .top
    )
  }

  private func shapeButton(id: String, icon: ContextIconName, label: String) -> some View {
    let active = cardStyle.shape == id
    return Button {
      tooltipCoordinator?.dismiss()
      onSetCardShape(id)
    } label: {
      ContextIcon(icon, size: 15)
    }
    .buttonStyle(ConcentricBarButtonStyle(active: active))
    .accessibilityLabel(label)
    .accessibilityAddTraits(active ? .isSelected : [])
    .accessibilityRemoveTraits(active ? [] : .isSelected)
    .accessibilityIdentifier("selection-card-shape-\(id)")
    .canvasHoverTooltip(id: "selection.card_shape.\(id)", label: label, placement: .top)
  }
}
