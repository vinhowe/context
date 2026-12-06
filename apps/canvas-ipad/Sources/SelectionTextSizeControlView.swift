import SwiftUI

/// Canonical style metadata decoded once at runtime from Rust (`canvas_style_schema_json`).
struct CanvasStyleSchema: Decodable, Sendable {
  struct TextSizePreset: Identifiable, Decodable, Sendable {
    let id: String
    let short_label: String
    let copy_id: String
    let fallback_label: String
    let size_px: Double
  }

  struct VoiceSpec: Identifiable, Decodable, Sendable {
    let id: String
    let label: String
    let x_height: Double
    let cap_height: Double
    let ascent: Double
    let descent: Double
    let bold_weight: Int
    let heading_tracking_em: Double
  }

  struct CardFillPreset: Identifiable, Decodable, Sendable {
    let id: String
    let label: String
    let light: OklchColor
    let dark: OklchColor
  }

  struct CardShapePaddingSpec: Decodable, Sendable {
    let rect: [Double]
    let ellipse: [Double]
    let diamond: [Double]
    let loose: [Double]
    let narrow_pad_x_ratio: Double
  }

  let text_font_size_min_px: Double
  let text_font_size_max_px: Double
  let text_size_presets: [TextSizePreset]
  let target_x_height: Double
  let prose_line_height_em: Double
  let heading_scales: [Double]
  let voices: [VoiceSpec]
  let card_fill_presets: [CardFillPreset]?
  let card_shape_padding: CardShapePaddingSpec?

  static let shared: CanvasStyleSchema = loadFromRust()

  private static let empty = CanvasStyleSchema(
    text_font_size_min_px: 10,
    text_font_size_max_px: 2048,
    text_size_presets: [],
    target_x_height: 0.52,
    prose_line_height_em: 1.4,
    heading_scales: [1.5, 1.25, 1.08],
    voices: [],
    card_fill_presets: [],
    card_shape_padding: nil
  )

  func voice(_ id: String) -> VoiceSpec? {
    voices.first { $0.id == id }
  }

  private static func loadFromRust() -> CanvasStyleSchema {
    CanvasClientFFI.staticCall("style_schema") ?? .empty
  }
}

/// FigJam-style text size control (`-`, preset/pt trigger popover, `+`) for `SelectionBarView`.
/// Shows compact `S`/`M`/`L`/`XL` when matching a preset or the numeric `pt` value when custom,
/// and opens a native popover with one-tap presets plus arbitrary `pt` entry.
struct SelectionTextSizeControlView: View {
  @Environment(ReviewStore.self) private var review: ReviewStore?
  @Environment(CanvasTooltipCoordinator.self) private var tooltipCoordinator: CanvasTooltipCoordinator?

  let size: Double?
  let onSetTextSize: (Double) -> Void
  let onAdjustSize: (Double) -> Void

  @State private var showPopover = false
  @State private var customSizeText = ""

  private static var styleSchema: CanvasStyleSchema { CanvasStyleSchema.shared }
  private static var minFontSizePx: Double { styleSchema.text_font_size_min_px }
  private static var maxFontSizePx: Double { styleSchema.text_font_size_max_px }
  static var presets: [CanvasStyleSchema.TextSizePreset] { styleSchema.text_size_presets }

  private var activePreset: CanvasStyleSchema.TextSizePreset? {
    guard let size else { return nil }
    return Self.presets.first { abs($0.size_px - size) < 0.5 }
  }

  private var triggerReadout: String {
    guard let size else { return "Mixed" }
    if let preset = activePreset {
      return preset.short_label
    }
    return "\(Int(size.rounded()))"
  }

  private var accessibilityValueText: String {
    guard let size else { return "Mixed" }
    let rounded = Int(size.rounded())
    if let preset = activePreset {
      let label = review?.entry(id: preset.copy_id)?.template ?? preset.fallback_label
      return "\(label), \(rounded) pt"
    }
    return "\(rounded) pt"
  }

  private var parsedCustomSize: Double? {
    Self.parseCustomSize(customSizeText)
  }

  var body: some View {
    let menuLabel = review?.entry(id: "text_size.presets_label")?.template ?? "Text size"

    HStack(spacing: 4) {
      Button {
        tooltipCoordinator?.dismiss()
        onAdjustSize(-2.0)
      } label: {
        ContextIcon(.minus, size: 15)
      }
      .buttonStyle(ConcentricBarButtonStyle(active: false))
      .accessibilityLabel("Decrease font size")
      .accessibilityIdentifier("selection-font-size-minus")
      .canvasHoverTooltip(
        id: "selection.text_size.minus",
        label: "Smaller text",
        placement: .top
      )

      Button {
        tooltipCoordinator?.dismiss()
        syncDraftFromSize()
        showPopover.toggle()
      } label: {
        HStack(spacing: 3) {
          Text(triggerReadout)
            .font(.subheadline.weight(.medium).monospacedDigit())
            .opticalCapTrim(textStyle: .subheadline, weight: .medium)
          ContextIcon(.chevronDown, size: 11, strokeWidth: 2.25)
            .foregroundStyle(showPopover ? Color(uiColor: .systemBackground).opacity(0.75) : Color.secondary)
        }
      }
      .buttonStyle(ConcentricBarButtonStyle(active: showPopover, horizontalPadding: 8, minWidth: 44))
      .accessibilityLabel(menuLabel)
      .accessibilityValue(accessibilityValueText)
      .accessibilityIdentifier("selection-font-size-value")
      .canvasHoverTooltip(
        id: "selection.text_size",
        label: menuLabel,
        placement: .top,
        enabled: !showPopover
      )
      .popover(isPresented: $showPopover, arrowEdge: .bottom) {
        popoverContent
          .presentationCompactAdaptation(.popover)
      }
      .onChange(of: size) { _, _ in
        if showPopover {
          syncDraftFromSize()
        }
      }

      Button {
        tooltipCoordinator?.dismiss()
        onAdjustSize(2.0)
      } label: {
        ContextIcon(.plus, size: 15)
      }
      .buttonStyle(ConcentricBarButtonStyle(active: false))
      .accessibilityLabel("Increase font size")
      .accessibilityIdentifier("selection-font-size-plus")
      .canvasHoverTooltip(
        id: "selection.text_size.plus",
        label: "Larger text",
        placement: .top
      )
    }
  }

  private var popoverContent: some View {
    VStack(alignment: .leading, spacing: 4) {
      ForEach(Self.presets) { preset in
        presetRow(preset)
      }

      Divider()
        .padding(.vertical, 2)

      customSizeRow
    }
    .padding(8)
    .frame(width: 224)
  }

  private func presetRow(_ preset: CanvasStyleSchema.TextSizePreset) -> some View {
    let active = activePreset?.id == preset.id
    return Button {
      onSetTextSize(preset.size_px)
      showPopover = false
    } label: {
      HStack(spacing: 8) {
        Text(preset.short_label)
          .font(.caption.weight(.semibold))
          .foregroundStyle(active ? Color(uiColor: .systemBackground).opacity(0.85) : Color.secondary)
          .frame(width: 22, alignment: .leading)
        CopyText(id: preset.copy_id, fallback: preset.fallback_label, textStyle: .subheadline, bold: active)
          .foregroundStyle(active ? Color(uiColor: .systemBackground) : Color.primary)
        Spacer(minLength: 8)
        Text("\(Int(preset.size_px))")
          .font(.subheadline.monospacedDigit())
          .foregroundStyle(active ? Color(uiColor: .systemBackground).opacity(0.85) : Color.secondary)
        ContextIcon(.check, size: 13, strokeWidth: 2.25)
          .foregroundStyle(active ? Color(uiColor: .systemBackground) : Color.clear)
          .frame(width: 14)
      }
      .padding(.horizontal, 8)
      .frame(minHeight: 36)
      .background(
        active ? Color.primary : Color.clear,
        in: RoundedRectangle(cornerRadius: 8, style: .continuous)
      )
      .contentShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
    }
    .buttonStyle(NativeTapButtonStyle())
    .accessibilityAddTraits(active ? .isSelected : [])
    .accessibilityRemoveTraits(active ? [] : .isSelected)
    .accessibilityIdentifier("selection-font-size-preset-\(preset.id)")
  }

  private var customSizeRow: some View {
    HStack(spacing: 6) {
      CopyText(id: "text_size.custom_label", fallback: "Custom", textStyle: .subheadline)
        .foregroundStyle(.secondary)
      Spacer(minLength: 4)
      TextField(size == nil ? "Mixed" : "16", text: $customSizeText)
        .keyboardType(.numberPad)
        .multilineTextAlignment(.trailing)
        .font(.subheadline.monospacedDigit())
        .frame(width: 54)
        .padding(.horizontal, 6)
        .padding(.vertical, 5)
        .background(
          Color.primary.opacity(0.06),
          in: RoundedRectangle(cornerRadius: 6, style: .continuous)
        )
        .overlay(
          RoundedRectangle(cornerRadius: 6, style: .continuous)
            .strokeBorder(Color.primary.opacity(0.16), lineWidth: 1)
        )
        .onSubmit {
          commitCustomSize()
        }
        .accessibilityLabel("Custom text size in points")
        .accessibilityIdentifier("selection-font-size-custom-input")
      CopyText(id: "text_size.unit_pt", fallback: "pt", textStyle: .caption)
        .foregroundStyle(.secondary)
      Button {
        commitCustomSize()
      } label: {
        ContextIcon(.check, size: 13, strokeWidth: 2.25)
          .frame(width: 28, height: 28)
          .foregroundStyle(parsedCustomSize != nil ? Color(uiColor: .systemBackground) : Color.secondary)
          .background(
            parsedCustomSize != nil ? Color.primary : Color.primary.opacity(0.08),
            in: RoundedRectangle(cornerRadius: 6, style: .continuous)
          )
      }
      .buttonStyle(NativeTapButtonStyle())
      .disabled(parsedCustomSize == nil)
      .accessibilityLabel("Apply custom text size")
      .accessibilityIdentifier("selection-font-size-custom-apply")
    }
    .padding(.horizontal, 8)
    .padding(.vertical, 2)
  }

  private func syncDraftFromSize() {
    if let size {
      customSizeText = "\(Int(size.rounded()))"
    } else {
      customSizeText = ""
    }
  }

  private func commitCustomSize() {
    guard let parsed = parsedCustomSize else { return }
    onSetTextSize(parsed)
    showPopover = false
  }

  static func parseCustomSize(_ raw: String) -> Double? {
    var trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    if trimmed.hasSuffix("pt") || trimmed.hasSuffix("px") {
      trimmed = String(trimmed.dropLast(2)).trimmingCharacters(in: .whitespacesAndNewlines)
    }
    guard let value = Double(trimmed), value.isFinite, value > 0 else { return nil }
    let clamped = min(maxFontSizePx, max(minFontSizePx, value))
    return clamped.rounded()
  }
}
