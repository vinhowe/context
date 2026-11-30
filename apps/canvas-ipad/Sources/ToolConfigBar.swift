import SwiftUI

/// Concentric contextual tool configuration bar (GoodNotes-style 3 size presets, custom OKLCH palette, eraser mode).
struct ToolConfigBar: View {
  @Environment(ReviewStore.self) private var review: ReviewStore?
  @Environment(CanvasTooltipCoordinator.self) private var tooltipCoordinator: CanvasTooltipCoordinator?

  let bridge: CanvasEngineBridge
  @State private var editingPenSlot: Int?
  @State private var editingEraserSlot: Int?
  @State private var showAddColor = false
  @State private var draftColor = Color(red: 0.42, green: 0.32, blue: 0.92)

  var body: some View {
    ViewThatFits(in: .horizontal) {
      barContent
      ScrollView(.horizontal, showsIndicators: false) {
        barContent
      }
      .fixedSize(horizontal: false, vertical: true)
    }
  }

  @ViewBuilder
  private var barContent: some View {
    if bridge.toolMode == .ink {
      inkConfigBar
    } else if bridge.toolMode == .eraser {
      eraserConfigBar
    }
  }

  private var inkConfigBar: some View {
    FloatingBar {
      ForEach(0..<3, id: \.self) { idx in
        penPresetButton(idx: idx)
      }

      Divider().frame(height: 18)

      ForEach(Array(bridge.colors.enumerated()), id: \.offset) { idx, oklch in
        colorSwatchButton(idx: idx, oklch: oklch)
      }

      Button {
        tooltipCoordinator?.dismiss()
        showAddColor = true
      } label: {
        Image(systemName: "plus")
          .font(.body.weight(.semibold))
          .frame(width: 36, height: 36)
          .contentShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
      }
      .buttonStyle(NativeTapButtonStyle())
      .accessibilityLabel(review?.entry(id: "tool.add_color")?.template ?? "Add color")
      .canvasHoverTooltip(
        id: "tool_config.add_color",
        label: review?.entry(id: "tool.add_color")?.template ?? "Add color",
        placement: .top,
        enabled: !showAddColor
      )
      .popover(isPresented: $showAddColor) {
        VStack(spacing: 12) {
          ColorPicker("New ink color", selection: $draftColor, supportsOpacity: false)
            .font(.body.weight(.medium))
          Button {
            bridge.addColor(draftColor)
            showAddColor = false
          } label: {
            CopyText(id: "tool.add_color", fallback: "Add color", bold: true, opticalCapTrim: true)
              .frame(maxWidth: .infinity, minHeight: 36)
              .foregroundStyle(Color(uiColor: .systemBackground))
              .background(Color.primary, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
          }
          .buttonStyle(NativeTapButtonStyle())
        }
        .padding(16)
        .frame(width: 240)
      }
    }
  }

  private func penPresetButton(idx: Int) -> some View {
    let active = bridge.activePenPreset == idx
    let width = bridge.penPresets[idx]
    let dotDiameter = CGFloat(max(5, min(20, width * 1.45 + 3)))
    return Button {
      tooltipCoordinator?.dismiss()
      if active {
        editingPenSlot = idx
      } else {
        bridge.selectPenPreset(idx)
      }
    } label: {
      ZStack {
        Circle()
          .fill(active ? Color(uiColor: .systemBackground) : Color.primary)
          .frame(width: dotDiameter, height: dotDiameter)
      }
      .frame(width: 36, height: 36)
      .background(
        active ? Color.primary : Color.clear,
        in: RoundedRectangle(cornerRadius: 8, style: .continuous)
      )
      .contentShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
    }
    .buttonStyle(NativeTapButtonStyle())
    .accessibilityLabel(String(format: "Pen %.1f pt", width))
    .canvasHoverTooltip(
      id: "tool_config.pen.\(idx)",
      label: String(format: "Pen %.1f pt", width),
      placement: .top,
      enabled: editingPenSlot == nil
    )
    .popover(
      isPresented: Binding(
        get: { editingPenSlot == idx },
        set: { if !$0 { editingPenSlot = nil } }
      )
    ) {
      VStack(alignment: .leading, spacing: 10) {
        HStack(alignment: .firstTextBaseline) {
          CopyText(id: "tool.pen_size", fallback: "Pen size", textStyle: .subheadline, bold: true)
          Spacer()
          Text(String(format: "%.1f pt", bridge.penPresets[idx]))
            .font(.subheadline.monospacedDigit())
            .foregroundStyle(.secondary)
        }
        Slider(
          value: Binding(
            get: { Double(bridge.penPresets[idx]) },
            set: { bridge.setPenPresetWidth(idx, width: Float($0)) }
          ),
          in: 1.0...24.0,
          step: 0.5
        )
      }
      .padding(16)
      .frame(width: 220)
    }
  }

  private func colorSwatchButton(idx: Int, oklch: OklchColor) -> some View {
    let active = bridge.activeColorIndex == idx
    return Button {
      tooltipCoordinator?.dismiss()
      bridge.selectColor(idx)
    } label: {
      ZStack {
        if active {
          Circle()
            .strokeBorder(Color.primary, lineWidth: 2)
            .frame(width: 26, height: 26)
        }
        Circle()
          .fill(oklch.swiftUIColor)
          .overlay(Circle().strokeBorder(Color.primary.opacity(0.18), lineWidth: 0.75))
          .frame(width: 19, height: 19)
      }
      .frame(width: 36, height: 36)
      .contentShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
    }
    .buttonStyle(NativeTapButtonStyle())
    .accessibilityLabel("Ink color \(idx + 1)")
    .canvasHoverTooltip(
      id: "tool_config.color.\(idx)",
      label: "Ink color \(idx + 1)",
      placement: .top
    )
  }

  private var eraserConfigBar: some View {
    FloatingBar {
      ForEach(0..<3, id: \.self) { idx in
        eraserPresetButton(idx: idx)
      }

      Divider().frame(height: 18)

      Button {
        tooltipCoordinator?.dismiss()
        bridge.setEraserMode(.vectorSplit)
      } label: {
        CopyText(id: "eraser.mode_pixel", fallback: "Pixel", opticalCapTrim: true)
      }
      .buttonStyle(ConcentricBarButtonStyle(active: bridge.eraserMode == .vectorSplit))
      .canvasHoverTooltip(
        id: "tool_config.eraser.pixel",
        label: "Erase parts of strokes",
        placement: .top
      )

      Button {
        tooltipCoordinator?.dismiss()
        bridge.setEraserMode(.wholeStroke)
      } label: {
        CopyText(id: "eraser.mode_stroke", fallback: "Stroke", opticalCapTrim: true)
      }
      .buttonStyle(ConcentricBarButtonStyle(active: bridge.eraserMode == .wholeStroke))
      .canvasHoverTooltip(
        id: "tool_config.eraser.stroke",
        label: "Erase whole strokes",
        placement: .top
      )
    }
  }

  private func eraserPresetButton(idx: Int) -> some View {
    let active = bridge.activeEraserPreset == idx
    let radius = bridge.eraserPresets[idx]
    let ringDiameter = CGFloat(max(8, min(24, radius * 0.42 + 6)))
    return Button {
      tooltipCoordinator?.dismiss()
      if active {
        editingEraserSlot = idx
      } else {
        bridge.selectEraserPreset(idx)
      }
    } label: {
      ZStack {
        Circle()
          .strokeBorder(
            active ? Color(uiColor: .systemBackground) : Color.primary,
            lineWidth: 1.75
          )
          .frame(width: ringDiameter, height: ringDiameter)
      }
      .frame(width: 36, height: 36)
      .background(
        active ? Color.primary : Color.clear,
        in: RoundedRectangle(cornerRadius: 8, style: .continuous)
      )
      .contentShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
    }
    .buttonStyle(NativeTapButtonStyle())
    .accessibilityLabel("Eraser \(Int(radius.rounded())) pt")
    .canvasHoverTooltip(
      id: "tool_config.eraser.\(idx)",
      label: "Eraser \(Int(radius.rounded())) pt",
      placement: .top,
      enabled: editingEraserSlot == nil
    )
    .popover(
      isPresented: Binding(
        get: { editingEraserSlot == idx },
        set: { if !$0 { editingEraserSlot = nil } }
      )
    ) {
      VStack(alignment: .leading, spacing: 10) {
        HStack(alignment: .firstTextBaseline) {
          CopyText(id: "tool.eraser_radius", fallback: "Eraser size", textStyle: .subheadline, bold: true)
          Spacer()
          Text("\(Int(bridge.eraserPresets[idx].rounded())) pt")
            .font(.subheadline.monospacedDigit())
            .foregroundStyle(.secondary)
        }
        Slider(
          value: Binding(
            get: { Double(bridge.eraserPresets[idx]) },
            set: { bridge.setEraserPresetRadius(idx, radius: Float($0)) }
          ),
          in: 4.0...64.0,
          step: 1.0
        )
      }
      .padding(16)
      .frame(width: 220)
    }
  }
}
