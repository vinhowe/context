import SwiftUI

/// Concentric contextual tool configuration bar (GoodNotes-style 3 size presets, custom OKLCH palette, eraser mode).
/// Aligns and orients automatically alongside the primary `CanvasToolDockView` on any screen edge.
struct ToolConfigBar: View {
  @Environment(\.colorScheme) private var colorScheme
  @Environment(ReviewStore.self) private var review: ReviewStore?
  @Environment(CanvasTooltipCoordinator.self) private var tooltipCoordinator: CanvasTooltipCoordinator?

  let bridge: CanvasEngineBridge
  var edge: ToolbarDockEdge = .bottom
  var isDragging: Bool = false
  @State private var editingPenSlot: Int?
  @State private var editingEraserSlot: Int?
  @State private var showAddColor = false
  @State private var draftColor = Color(red: 0.42, green: 0.32, blue: 0.92)

  private var isDark: Bool { colorScheme == .dark }
  private var isVertical: Bool { edge.isVertical }
  private var tooltipPlacement: CanvasTooltipPlacement { edge.tooltipPlacement }
  private var popoverArrowEdge: Edge { edge.popoverArrowEdge }
  private var tooltipsEnabled: Bool { !isDragging }

  private var podGroupLayout: AnyLayout {
    isVertical
      ? AnyLayout(VStackLayout(alignment: edge.verticalPodAlignment, spacing: 8))
      : AnyLayout(HStackLayout(spacing: 8))
  }

  var body: some View {
    ViewThatFits(in: isVertical ? .vertical : .horizontal) {
      barContent
        .fixedSize()
      ScrollView(isVertical ? .vertical : .horizontal, showsIndicators: false) {
        barContent
          .fixedSize()
      }
      .id(isVertical)
      .scrollBounceBehavior(.basedOnSize)
      .fixedSize(horizontal: isVertical, vertical: !isVertical)
      .clipShape(RoundedRectangle(cornerRadius: DesignTokens.radiusPod, style: .continuous))
    }
    .onChange(of: isDragging) { _, dragging in
      if dragging {
        dismissPopovers()
      }
    }
    .onChange(of: edge) { _, _ in
      dismissPopovers()
    }
  }

  private func dismissPopovers() {
    editingPenSlot = nil
    editingEraserSlot = nil
    showAddColor = false
  }

  private var isHighlighter: Bool { bridge.toolMode == .highlighter }

  @ViewBuilder
  private var barContent: some View {
    if bridge.toolMode.isInkLike {
      inkConfigBar
    } else if bridge.toolMode == .eraser {
      eraserConfigBar
    }
  }

  private var inkConfigBar: some View {
    let penLabel = CanvasCopy.text("tool.pen_mode")
    let highlighterLabel = CanvasCopy.text("tool.highlighter_mode")
    return podGroupLayout {
      FloatingBar(axis: edge.axis) {
        Button {
          tooltipCoordinator?.dismiss()
          editingPenSlot = nil
          bridge.setToolMode(.ink)
        } label: {
          ContextIcon(.pen, size: 15)
        }
        .buttonStyle(ConcentricBarButtonStyle(active: !isHighlighter, horizontalPadding: 0, minWidth: 36))
        .accessibilityLabel(penLabel)
        .accessibilityIdentifier("tool-mode-pen")
        .canvasHoverTooltip(
          id: "tool_config.mode.pen",
          label: penLabel,
          placement: tooltipPlacement,
          enabled: tooltipsEnabled
        )

        Button {
          tooltipCoordinator?.dismiss()
          editingPenSlot = nil
          bridge.setToolMode(.highlighter)
        } label: {
          ContextIcon(.highlighter, size: 15)
        }
        .buttonStyle(ConcentricBarButtonStyle(active: isHighlighter, horizontalPadding: 0, minWidth: 36))
        .accessibilityLabel(highlighterLabel)
        .accessibilityIdentifier("tool-mode-highlighter")
        .canvasHoverTooltip(
          id: "tool_config.mode.highlighter",
          label: highlighterLabel,
          placement: tooltipPlacement,
          enabled: tooltipsEnabled
        )
      }

      FloatingBar(axis: edge.axis) {
        ForEach(0..<3, id: \.self) { idx in
          penPresetButton(idx: idx)
        }
      }

      FloatingBar(axis: edge.axis) {
        ForEach(Array(bridge.colors.enumerated()), id: \.offset) { idx, oklch in
          colorSwatchButton(idx: idx, oklch: oklch)
        }

        Button {
          tooltipCoordinator?.dismiss()
          showAddColor = true
        } label: {
          ContextIcon(.plus, size: 16, strokeWidth: 2.25)
        }
        .buttonStyle(ConcentricBarButtonStyle(active: false, horizontalPadding: 0, minWidth: 36))
        .accessibilityLabel(review?.entry(id: "tool.add_color")?.template ?? "Add color")
        .canvasHoverTooltip(
          id: "tool_config.add_color",
          label: review?.entry(id: "tool.add_color")?.template ?? "Add color",
          placement: tooltipPlacement,
          enabled: tooltipsEnabled && !showAddColor
        )
        .popover(isPresented: $showAddColor, arrowEdge: popoverArrowEdge) {
          VStack(spacing: 12) {
            ColorPicker("New ink color", selection: $draftColor, supportsOpacity: false)
              .font(.body.weight(.medium))
            Button {
              bridge.addColor(draftColor)
              showAddColor = false
            } label: {
              CopyText(id: "tool.add_color", fallback: "Add color", bold: true, opticalCapTrim: true)
                .frame(maxWidth: .infinity, minHeight: 36)
                .foregroundStyle(DesignTokens.podActiveFg.color(isDark: isDark))
                .surfacePodActive(cornerRadius: DesignTokens.radiusPodControl)
            }
            .buttonStyle(NativeTapButtonStyle())
          }
          .padding(16)
          .frame(width: 240)
          .presentationCompactAdaptation(.popover)
        }
      }
    }
  }

  private func penPresetButton(idx: Int) -> some View {
    let active = isHighlighter ? bridge.activeHighlighterPreset == idx : bridge.activePenPreset == idx
    let width = isHighlighter ? bridge.highlighterPresets[idx] : bridge.penPresets[idx]
    let dotDiameter = CGFloat(isHighlighter ? max(7, min(20, width * 0.4 + 4)) : max(5, min(20, width * 1.45 + 3)))
    return Button {
      tooltipCoordinator?.dismiss()
      if active {
        editingPenSlot = idx
      } else if isHighlighter {
        bridge.selectHighlighterPreset(idx)
      } else {
        bridge.selectPenPreset(idx)
      }
    } label: {
      Circle()
        .fill(
          active
            ? DesignTokens.podActiveFg.color(isDark: isDark)
            : DesignTokens.foreground.color(isDark: isDark)
        )
        .opacity(isHighlighter ? 0.55 : 1.0)
        .frame(width: dotDiameter, height: dotDiameter)
    }
    .buttonStyle(ConcentricBarButtonStyle(active: active, horizontalPadding: 0, minWidth: 36))
    .accessibilityLabel(String(format: "%@ %.1f pt", isHighlighter ? "Highlighter" : "Pen", width))
    .canvasHoverTooltip(
      id: "tool_config.pen.\(idx)",
      label: String(format: "%@ %.1f pt", isHighlighter ? "Highlighter" : "Pen", width),
      placement: tooltipPlacement,
      enabled: tooltipsEnabled && editingPenSlot == nil
    )
    .popover(
      isPresented: Binding(
        get: { editingPenSlot == idx },
        set: { if !$0 { editingPenSlot = nil } }
      ),
      arrowEdge: popoverArrowEdge
    ) {
      VStack(alignment: .leading, spacing: 10) {
        HStack(alignment: .firstTextBaseline) {
          CopyText(
            id: isHighlighter ? "tool.highlighter_size" : "tool.pen_size",
            fallback: isHighlighter ? "Highlighter size" : "Pen size",
            textStyle: .subheadline,
            bold: true
          )
          Spacer()
          Text(String(format: "%.1f pt", isHighlighter ? bridge.highlighterPresets[idx] : bridge.penPresets[idx]))
            .font(.subheadline.monospacedDigit())
            .foregroundStyle(.secondary)
        }
        Slider(
          value: Binding(
            get: { Double(isHighlighter ? bridge.highlighterPresets[idx] : bridge.penPresets[idx]) },
            set: {
              if isHighlighter {
                bridge.setHighlighterPresetWidth(idx, width: Float($0))
              } else {
                bridge.setPenPresetWidth(idx, width: Float($0))
              }
            }
          ),
          in: isHighlighter ? 8.0...64.0 : 1.0...24.0,
          step: isHighlighter ? 2.0 : 0.5
        )
      }
      .padding(16)
      .frame(width: 220)
      .presentationCompactAdaptation(.popover)
    }
  }

  private func colorSwatchButton(idx: Int, oklch: OklchColor) -> some View {
    let active = bridge.activeColorIndex == idx
    return Button {
      tooltipCoordinator?.dismiss()
      bridge.selectColor(idx)
    } label: {
      CeramicColorSwatch(color: oklch.adapted(isDark: isDark), selected: active, size: 19)
        .frame(width: 36, height: 36)
        .contentShape(RoundedRectangle(cornerRadius: DesignTokens.radiusPodControl, style: .continuous))
    }
    .buttonStyle(NativeTapButtonStyle())
    .accessibilityLabel("Ink color \(idx + 1)")
    .canvasHoverTooltip(
      id: "tool_config.color.\(idx)",
      label: "Ink color \(idx + 1)",
      placement: tooltipPlacement,
      enabled: tooltipsEnabled
    )
  }

  private var eraserConfigBar: some View {
    let modeHorizontalPadding: CGFloat = isVertical ? 8 : 12
    let modeMinWidth: CGFloat = isVertical ? 60 : 0
    return podGroupLayout {
      FloatingBar(axis: edge.axis) {
        ForEach(0..<3, id: \.self) { idx in
          eraserPresetButton(idx: idx)
        }
      }

      FloatingBar(axis: edge.axis) {
        Button {
          tooltipCoordinator?.dismiss()
          bridge.setEraserMode(.vectorSplit)
        } label: {
          CopyText(id: "eraser.mode_pixel", fallback: "Pixel", opticalCapTrim: true)
        }
        .buttonStyle(
          ConcentricBarButtonStyle(
            active: bridge.eraserMode == .vectorSplit,
            horizontalPadding: modeHorizontalPadding,
            minWidth: modeMinWidth
          )
        )
        .canvasHoverTooltip(
          id: "tool_config.eraser.pixel",
          label: "Erase parts of strokes",
          placement: tooltipPlacement,
          enabled: tooltipsEnabled
        )

        Button {
          tooltipCoordinator?.dismiss()
          bridge.setEraserMode(.wholeStroke)
        } label: {
          CopyText(id: "eraser.mode_stroke", fallback: "Stroke", opticalCapTrim: true)
        }
        .buttonStyle(
          ConcentricBarButtonStyle(
            active: bridge.eraserMode == .wholeStroke,
            horizontalPadding: modeHorizontalPadding,
            minWidth: modeMinWidth
          )
        )
        .canvasHoverTooltip(
          id: "tool_config.eraser.stroke",
          label: "Erase whole strokes",
          placement: tooltipPlacement,
          enabled: tooltipsEnabled
        )
      }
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
      Circle()
        .strokeBorder(
          active
            ? DesignTokens.podActiveFg.color(isDark: isDark)
            : DesignTokens.foreground.color(isDark: isDark),
          lineWidth: 1.75
        )
        .frame(width: ringDiameter, height: ringDiameter)
    }
    .buttonStyle(ConcentricBarButtonStyle(active: active, horizontalPadding: 0, minWidth: 36))
    .accessibilityLabel("Eraser \(Int(radius.rounded())) pt")
    .canvasHoverTooltip(
      id: "tool_config.eraser.\(idx)",
      label: "Eraser \(Int(radius.rounded())) pt",
      placement: tooltipPlacement,
      enabled: tooltipsEnabled && editingEraserSlot == nil
    )
    .popover(
      isPresented: Binding(
        get: { editingEraserSlot == idx },
        set: { if !$0 { editingEraserSlot = nil } }
      ),
      arrowEdge: popoverArrowEdge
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
      .presentationCompactAdaptation(.popover)
    }
  }
}
