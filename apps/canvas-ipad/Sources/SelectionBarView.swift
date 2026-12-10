import SwiftUI

/// Unified floating selection bar driven by Rust's `SelectionOverlayView`.
/// Shows typography controls for cards/loose text, color/width for ink, and universal Duplicate/Z-order/Delete for any selection.
struct SelectionBarView: View {
  @Environment(\.colorScheme) private var colorScheme
  @Environment(ReviewStore.self) private var review: ReviewStore?
  @Environment(CanvasTooltipCoordinator.self) private var tooltipCoordinator: CanvasTooltipCoordinator?

  private var isDark: Bool { colorScheme == .dark }

  let hasSelection: Bool
  let selectedCount: Int
  let isEditing: Bool
  let canGroup: Bool
  let canUngroup: Bool
  var hasMediaSelection: Bool = false
  var activeMediaLock: Bool? = nil
  var hasAspectLockSelection: Bool = false
  var activeAspectLock: Bool? = nil
  var hasUnlockedSelection: Bool = true
  var maxWidth: CGFloat? = nil
  let textStyle: CanvasTextStyle?
  var cardStyle: CanvasCardSurfaceStyle? = nil
  let inkStyle: CanvasInkStyle?
  let sectionStyle: CanvasSectionStyle?
  let connectorStyle: CanvasConnectorStyle?
  var mediaStyle: CanvasMediaStyle? = nil
  var linkUnfurlStyle: CanvasLinkUnfurlStyle? = nil
  let colors: [OklchColor]
  let onSetFont: (String) -> Void
  let onSetAlign: (String) -> Void
  var onSetVerticalAlign: (String) -> Void = { _ in }
  let onSetTextSizing: (String) -> Void
  let onSetTextSize: (Double) -> Void
  let onAdjustSize: (Double) -> Void
  var onSetCardFill: (OklchColor) -> Void = { _ in }
  var onSetCardShape: (String) -> Void = { _ in }
  var onSetCardStroke: (OklchColor?, Float) -> Void = { _, _ in }
  let onSetInkColor: (OklchColor) -> Void
  let onAdjustInkWidth: (Float) -> Void
  let onSetSectionFill: (OklchColor) -> Void
  var onSetSectionHidden: (Bool) -> Void = { _ in }
  let onSetConnectorColor: (OklchColor) -> Void
  let onAdjustConnectorWidth: (Float) -> Void
  let onSetConnectorCaps: (String, String) -> Void
  var onSetConnectorRouting: (String) -> Void = { _ in }
  var onSetMediaFrame: (String) -> Void = { _ in }
  var onSetMediaCropping: (Bool) -> Void = { _ in }
  var onResetMediaCrop: () -> Void = {}
  var onSetLinkUnfurlSize: (String) -> Void = { _ in }
  let onEditConnectorLabel: () -> Void
  let onRunAction: (String) -> Void

  private var voices: [CanvasStyleSchema.VoiceSpec] {
    CanvasStyleSchema.shared.voices
  }

  private var hasStyleSection: Bool {
    textStyle != nil || cardStyle != nil || inkStyle != nil || sectionStyle != nil || connectorStyle != nil || mediaStyle != nil || linkUnfurlStyle != nil
  }

  var body: some View {
    HorizontalOverflowBar(maxWidth: maxWidth) {
      barContent
    }
  }

  private var barContent: some View {
    FloatingBar {
      if let style = textStyle {
        textSection(style: style)
      }
      if let card = cardStyle {
        if textStyle != nil { Divider().frame(height: 18) }
        SelectionCardControlsView(
          cardStyle: card,
          colors: colors,
          onSetCardFill: onSetCardFill,
          onSetCardShape: onSetCardShape,
          onSetCardStroke: onSetCardStroke
        )
      }
      if let ink = inkStyle {
        if textStyle != nil || cardStyle != nil { Divider().frame(height: 18) }
        inkSection(ink: ink)
      }
      if let sec = sectionStyle {
        if textStyle != nil || cardStyle != nil || inkStyle != nil { Divider().frame(height: 18) }
        swatchRow(current: sec.fill, tolL: 0.04, tolC: 0.04, tolH: 8, accessibilityLabel: "Change section tint", idPrefix: "selection-section-color", onSelect: onSetSectionFill)
        let hidden = sec.is_hidden == true
        barIconButton(icon: hidden ? .eye : .eyeOff, active: hidden, selectable: true, label: CanvasCopy.text(hidden ? "section.reveal" : "section.hide"), identifier: "selection-section-hidden", tooltipId: "selection.section.hidden") { onSetSectionHidden(!hidden) }
      }
      if let conn = connectorStyle {
        if textStyle != nil || inkStyle != nil || sectionStyle != nil { Divider().frame(height: 18) }
        connectorSection(connector: conn)
      }
      if let media = mediaStyle {
        if textStyle != nil || cardStyle != nil || inkStyle != nil || sectionStyle != nil || connectorStyle != nil { Divider().frame(height: 18) }
        SelectionMediaControlsView(
          mediaStyle: media,
          canCrop: selectedCount == 1 && activeMediaLock != true,
          onSetMediaFrame: onSetMediaFrame,
          onSetMediaCropping: onSetMediaCropping,
          onResetMediaCrop: onResetMediaCrop
        )
      }
      if let unfurl = linkUnfurlStyle {
        if textStyle != nil || cardStyle != nil || inkStyle != nil || sectionStyle != nil || connectorStyle != nil || mediaStyle != nil { Divider().frame(height: 18) }
        SelectionLinkUnfurlControlsView(linkUnfurlStyle: unfurl, onSetSize: onSetLinkUnfurlSize)
      }
      if !isEditing && hasSelection {
        if selectedCount >= 2 {
          if hasStyleSection { Divider().frame(height: 18) }
          SelectionAlignControlsView(
            selectedCount: selectedCount,
            isEnabled: hasUnlockedSelection,
            onRunAction: onRunAction
          )
          .disabled(!hasUnlockedSelection)
          .opacity(hasUnlockedSelection ? 1.0 : 0.38)
        }
        if hasStyleSection || selectedCount >= 2 { Divider().frame(height: 18) }
        universalActionsSection
      }
    }
  }

  @ViewBuilder
  private func textSection(style: CanvasTextStyle) -> some View {
    ForEach(voices, id: \.id) { voice in
      let active = style.font == voice.id
      Button {
        tooltipCoordinator?.dismiss()
        onSetFont(voice.id)
      } label: {
        BaselineAlignedVoiceLabel(voice: voice.id, label: voice.label)
      }
      .buttonStyle(ConcentricBarButtonStyle(active: active))
      .accessibilityLabel(voice.label)
      .accessibilityAddTraits(active ? .isSelected : [])
      .accessibilityRemoveTraits(active ? [] : .isSelected)
      .accessibilityIdentifier("selection-font-\(voice.id)")
      .canvasHoverTooltip(id: "selection.font.\(voice.id)", label: "\(voice.label) font", placement: .top)
    }

    Divider().frame(height: 18)

    SelectionTextSizeControlView(
      size: style.base_font_size,
      onSetTextSize: onSetTextSize,
      onAdjustSize: onAdjustSize
    )

    Divider().frame(height: 18)

    barIconButton(
      icon: .textAlignLeft, active: style.align == "left", selectable: true,
      label: "Align left", identifier: "selection-align-left", tooltipId: "selection.align.left"
    ) { onSetAlign("left") }
    barIconButton(
      icon: .textAlignCenter, active: style.align == "center", selectable: true,
      label: "Align center", identifier: "selection-align-center", tooltipId: "selection.align.center"
    ) { onSetAlign("center") }
    barIconButton(
      icon: .textAlignRight, active: style.align == "right", selectable: true,
      label: "Align right", identifier: "selection-align-right", tooltipId: "selection.align.right"
    ) { onSetAlign("right") }
    if let cardStyle {
      Divider().frame(height: 18)
      barIconButton(icon: .alignTop, active: cardStyle.vertical_align == "top", selectable: true, label: "Align top", identifier: "selection-valign-top", tooltipId: "selection.valign.top") { onSetVerticalAlign("top") }
      barIconButton(icon: .alignCenterV, active: cardStyle.vertical_align == "middle", selectable: true, label: "Align middle", identifier: "selection-valign-middle", tooltipId: "selection.valign.middle") { onSetVerticalAlign("middle") }
      barIconButton(icon: .alignBottom, active: cardStyle.vertical_align == "bottom", selectable: true, label: "Align bottom", identifier: "selection-valign-bottom", tooltipId: "selection.valign.bottom") { onSetVerticalAlign("bottom") }
    }

    Divider().frame(height: 18)

    let autoWLabel = review?.entry(id: "text_sizing.auto_width")?.template ?? "Auto width"
    let autoHLabel = review?.entry(id: "text_sizing.auto_height")?.template ?? "Auto height"
    let fixedLabel = review?.entry(id: "text_sizing.fixed")?.template ?? "Fixed size"
    barIconButton(
      icon: .moveH, active: style.sizing == "auto_width", selectable: true, dismissTooltip: false,
      label: autoWLabel, identifier: "selection-sizing-auto_width", tooltipId: "selection.sizing.auto_width"
    ) { onSetTextSizing("auto_width") }
    barIconButton(
      icon: .moveV, active: style.sizing == "auto_height", selectable: true, dismissTooltip: false,
      label: autoHLabel, identifier: "selection-sizing-auto_height", tooltipId: "selection.sizing.auto_height"
    ) { onSetTextSizing("auto_height") }
    barIconButton(
      icon: .scan, active: style.sizing == "fixed", selectable: true, dismissTooltip: false,
      label: fixedLabel, identifier: "selection-sizing-fixed", tooltipId: "selection.sizing.fixed"
    ) { onSetTextSizing("fixed") }
  }

  @ViewBuilder
  private func inkSection(ink: CanvasInkStyle) -> some View {
    swatchRow(
      current: ink.color,
      adaptForTheme: true,
      accessibilityLabel: "Recolor ink",
      idPrefix: "selection-ink-color",
      onSelect: onSetInkColor
    )
    widthStepper(
      value: ink.base_width.map(Double.init),
      noun: "stroke",
      idKind: "ink",
      onAdjust: onAdjustInkWidth
    )
  }

  @ViewBuilder
  private func connectorSection(connector: CanvasConnectorStyle) -> some View {
    let activeCaps = connectorCapPreset(connector)
    swatchRow(
      current: connector.color,
      tolL: 0.04,
      tolC: 0.04,
      tolH: 8,
      adaptForTheme: true,
      accessibilityLabel: "Recolor connector",
      idPrefix: "selection-connector-color",
      onSelect: onSetConnectorColor
    )
    widthStepper(
      value: connector.width.map(Double.init),
      noun: "connector",
      idKind: "connector",
      onAdjust: onAdjustConnectorWidth
    )

    Divider().frame(height: 18)

    barIconButton(
      icon: .minus, active: activeCaps == "none", selectable: true,
      label: "No arrows", identifier: "selection-connector-caps-none", tooltipId: "selection.selection-connector-caps-none"
    ) { onSetConnectorCaps("none", "none") }
    barIconButton(
      icon: .arrowRight, active: activeCaps == "end", selectable: true,
      label: "End arrow", identifier: "selection-connector-caps-end", tooltipId: "selection.selection-connector-caps-end"
    ) { onSetConnectorCaps("none", "arrow") }
    barIconButton(
      icon: .moveH, active: activeCaps == "both", selectable: true,
      label: "Both arrows", identifier: "selection-connector-caps-both", tooltipId: "selection.selection-connector-caps-both"
    ) { onSetConnectorCaps("arrow", "arrow") }

    Divider().frame(height: 18)

    barIconButton(
      icon: .connector, active: connector.routing == "elbow", selectable: true,
      label: CanvasCopy.text("connector.routing_elbow"),
      identifier: "selection-connector-routing-elbow", tooltipId: "selection.connector.routing_elbow"
    ) { onSetConnectorRouting("elbow") }
    barIconButton(
      icon: .lineStraight, active: connector.routing == "straight", selectable: true,
      label: CanvasCopy.text("connector.routing_straight"),
      identifier: "selection-connector-routing-straight", tooltipId: "selection.connector.routing_straight"
    ) { onSetConnectorRouting("straight") }
    barIconButton(
      icon: .tag, label: "Edit Connector Label", tooltipLabel: "Edit connector label",
      identifier: "selection-edit-connector-label", tooltipId: "selection.connector.edit_label",
      action: onEditConnectorLabel
    )
  }

  @ViewBuilder
  private var universalActionsSection: some View {
    if hasMediaSelection {
      let isAllLocked = activeMediaLock == true
      barIconButton(
        icon: isAllLocked ? .lockOpen : .lock, active: isAllLocked,
        label: isAllLocked ? "Unlock" : "Lock",
        accessibilityValue: isAllLocked ? "Locked" : "Unlocked",
        identifier: "selection-toggle-lock", tooltipId: "selection.toggle_lock", shortcut: "⇧⌘L"
      ) { onRunAction("arrange.toggle_lock") }
    }
    if hasAspectLockSelection {
      let isAllAspectLocked = activeAspectLock == true
      barIconButton(
        icon: .proportions, active: isAllAspectLocked,
        label: isAllAspectLocked ? "Unlock aspect ratio" : "Lock aspect ratio",
        accessibilityValue: isAllAspectLocked ? "Locked" : "Unlocked",
        identifier: "selection-toggle-aspect-lock", tooltipId: "selection.toggle_aspect_lock"
      ) { onRunAction("arrange.toggle_aspect_lock") }
    }
    if canGroup {
      barIconButton(
        icon: .group, label: "Group Selection", identifier: "selection-group",
        tooltipId: "selection.group", shortcut: "⌘G"
      ) { onRunAction("arrange.group") }
    }
    if canUngroup {
      barIconButton(
        icon: .ungroup, label: "Ungroup Selection", identifier: "selection-ungroup",
        tooltipId: "selection.ungroup", shortcut: "⇧⌘G"
      ) { onRunAction("arrange.ungroup") }
    }

    barIconButton(
      icon: .copy, enabled: hasUnlockedSelection, label: "Duplicate",
      identifier: "selection-duplicate", tooltipId: "selection.duplicate", shortcut: "⌘D"
    ) { onRunAction("edit.duplicate_selection") }
    barIconButton(
      icon: .arrowUp, enabled: hasUnlockedSelection, label: "Bring to Front",
      identifier: "selection-bring-forward", tooltipId: "selection.bring_forward", shortcut: "⌘]"
    ) { onRunAction("arrange.bring_forward") }
    barIconButton(
      icon: .arrowDown, enabled: hasUnlockedSelection, label: "Send to Back",
      identifier: "selection-send-backward", tooltipId: "selection.send_backward", shortcut: "⌘["
    ) { onRunAction("arrange.send_backward") }
    barIconButton(
      icon: .trash, enabled: hasUnlockedSelection, tint: .red, label: "Delete",
      identifier: "selection-delete", tooltipId: "selection.delete", shortcut: "⌫"
    ) { onRunAction("edit.delete_selection") }
  }

  private func swatchRow(
    current: OklchColor?,
    tolL: Float = 0.03,
    tolC: Float = 0.03,
    tolH: Float = 5,
    adaptForTheme: Bool = false,
    accessibilityLabel: String,
    idPrefix: String,
    onSelect: @escaping (OklchColor) -> Void
  ) -> some View {
    HStack(spacing: 4) {
      ForEach(Array(colors.enumerated()), id: \.offset) { idx, swatch in
        let isMatch = sameColor(swatch, current, tolL: tolL, tolC: tolC, tolH: tolH)
        let id = "\(idPrefix)-\(idx)"
        let displayColor = adaptForTheme ? swatch.adapted(isDark: isDark) : swatch
        Button {
          tooltipCoordinator?.dismiss()
          onSelect(swatch)
        } label: {
          CeramicColorSwatch(color: displayColor, selected: isMatch, size: 19)
            .frame(width: 32, height: 32)
            .contentShape(RoundedRectangle(cornerRadius: DesignTokens.radiusPodControl, style: .continuous))
        }
        .buttonStyle(NativeTapButtonStyle())
        .accessibilityLabel(accessibilityLabel)
        .accessibilityAddTraits(isMatch ? .isSelected : [])
        .accessibilityRemoveTraits(isMatch ? [] : .isSelected)
        .accessibilityIdentifier(id)
        .canvasHoverTooltip(id: "selection.\(id)", label: accessibilityLabel, placement: .top)
      }
    }
    .padding(.horizontal, 4)
  }

  @ViewBuilder
  private func widthStepper(
    value: Double?,
    noun: String,
    idKind: String,
    onAdjust: @escaping (Float) -> Void
  ) -> some View {
    barIconButton(
      icon: .minus,
      label: "Decrease \(noun) width",
      tooltipLabel: "Thinner \(noun)",
      identifier: "selection-\(idKind)-width-minus",
      tooltipId: "selection.\(idKind)_width.minus"
    ) { onAdjust(-1.0) }

    Text(mixedNumberLabel(value))
      .font(.subheadline.weight(.medium).monospacedDigit())
      .opticalCapTrim(textStyle: .subheadline, weight: .medium)
      .foregroundStyle(.secondary)
      .lineLimit(1)
      .fixedSize(horizontal: true, vertical: false)
      .frame(minWidth: 24)
      .padding(.horizontal, 2)

    barIconButton(
      icon: .plus,
      label: "Increase \(noun) width",
      tooltipLabel: "Thicker \(noun)",
      identifier: "selection-\(idKind)-width-plus",
      tooltipId: "selection.\(idKind)_width.plus"
    ) { onAdjust(1.0) }
  }

  @ViewBuilder
  private func barIconButton(
    icon: ContextIconName,
    active: Bool = false,
    selectable: Bool = false,
    enabled: Bool = true,
    dismissTooltip: Bool = true,
    tint: Color? = nil,
    label: String,
    tooltipLabel: String? = nil,
    accessibilityValue: String? = nil,
    identifier: String,
    tooltipId: String,
    shortcut: String? = nil,
    action: @escaping () -> Void
  ) -> some View {
    let base = Button {
      if dismissTooltip { tooltipCoordinator?.dismiss() }
      action()
    } label: {
      if let tint {
        ContextIcon(icon, size: 15).foregroundStyle(tint)
      } else {
        ContextIcon(icon, size: 15)
      }
    }
    .buttonStyle(ConcentricBarButtonStyle(active: active))
    .disabled(!enabled)
    .opacity(enabled ? 1.0 : 0.38)
    .accessibilityLabel(label)
    .accessibilityIdentifier(identifier)
    .canvasHoverTooltip(
      id: tooltipId,
      label: tooltipLabel ?? label,
      shortcut: shortcut,
      placement: .top,
      enabled: enabled
    )

    if selectable {
      base
        .accessibilityAddTraits(active ? .isSelected : [])
        .accessibilityRemoveTraits(active ? [] : .isSelected)
    } else if let accessibilityValue {
      base.accessibilityValue(accessibilityValue)
    } else {
      base
    }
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
    return min(raw, 360 - raw) < tolH
  }
}
