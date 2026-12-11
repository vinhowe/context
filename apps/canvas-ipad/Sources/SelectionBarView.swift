import SwiftUI

extension CanvasCardStyle {
  static let defaultCard = CanvasCardStyle(
    chrome: "card",
    sizing: "auto_height",
    align: "left",
    font: "serif",
    base_font_size: 14.0
  )
}

extension CanvasTextStyle {
  init(cardStyle: CanvasCardStyle) {
    self.sizing = cardStyle.sizing
    self.align = cardStyle.align
    self.font = cardStyle.font
    self.base_font_size = cardStyle.base_font_size
  }
}

extension CanvasSelectionOverlay {
  static let empty = CanvasSelectionOverlay(
    selected_ids: [],
    selection_box: nil,
    handles: [],
    rotate_handle: nil,
    hover_box: nil,
    marquee: nil,
    lasso_polygon: [],
    creating_text: nil,
    creating_card: nil,
    creating_section: nil,
    connector_handles: nil,
    connector_snap_point: nil,
    snap_guides: [],
    active_text_style: nil,
    active_card_style: nil,
    active_ink_style: nil,
    active_section_style: nil,
    active_connector_style: nil,
    active_media_style: nil,
    active_link_unfurl_style: nil,
    active_media_lock: nil,
    active_aspect_lock: nil,
    can_group: false,
    can_ungroup: false,
    context_actions: [],
    hover_cursor: "default"
  )
}

/// Unified floating selection bar driven directly by `CanvasEngineBridge.selectionOverlay`.
/// Shows typography, card surface, ink, section, connector, media, link-unfurl, alignment,
/// and universal selection actions in one cohesive concentric bar.
struct SelectionBarView: View {
  @Environment(\.colorScheme) private var colorScheme
  @Environment(ReviewStore.self) private var review: ReviewStore?
  @Environment(CanvasTooltipCoordinator.self) private var tooltipCoordinator: CanvasTooltipCoordinator?

  let bridge: CanvasEngineBridge
  let viewportSize: CGSize
  var maxWidth: CGFloat? = nil

  private var isDark: Bool { colorScheme == .dark }
  private var overlay: CanvasSelectionOverlay { bridge.selectionOverlay }
  private var hasSelection: Bool { !overlay.selected_ids.isEmpty }
  private var selectedCount: Int { overlay.selected_ids.count }
  private var isEditing: Bool { bridge.isInlineTextEditing }
  private var hasMediaSelection: Bool { overlay.context_actions.contains { $0.id == "arrange.toggle_lock" } }
  private var hasAspectLockSelection: Bool { overlay.context_actions.contains { $0.id == "arrange.toggle_aspect_lock" } }
  private var hasUnlockedSelection: Bool { overlay.context_actions.contains { $0.id == "edit.delete_selection" } }
  private var textStyle: CanvasTextStyle? {
    bridge.editSession.map { CanvasTextStyle(cardStyle: $0.style) } ?? overlay.active_text_style
  }
  private var cardStyle: CanvasCardSurfaceStyle? { isEditing ? nil : overlay.active_card_style }
  private var inkStyle: CanvasInkStyle? { isEditing ? nil : overlay.active_ink_style }
  private var sectionStyle: CanvasSectionStyle? { isEditing ? nil : overlay.active_section_style }
  private var connectorStyle: CanvasConnectorStyle? { isEditing ? nil : overlay.active_connector_style }
  private var mediaStyle: CanvasMediaStyle? { isEditing ? nil : overlay.active_media_style }
  private var linkUnfurlStyle: CanvasLinkUnfurlStyle? { isEditing ? nil : overlay.active_link_unfurl_style }

  private var hasStyleSection: Bool {
    textStyle != nil || cardStyle != nil || inkStyle != nil || sectionStyle != nil
      || connectorStyle != nil || mediaStyle != nil || linkUnfurlStyle != nil
  }

  private func runAction(_ actionId: String) {
    bridge.runAction(id: actionId, viewportW: viewportSize.width, viewportH: viewportSize.height)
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
        cardSection(card: card)
      }
      if let ink = inkStyle {
        if textStyle != nil || cardStyle != nil { Divider().frame(height: 18) }
        inkSection(ink: ink)
      }
      if let sec = sectionStyle {
        if textStyle != nil || cardStyle != nil || inkStyle != nil { Divider().frame(height: 18) }
        swatchRow(
          current: sec.fill, tolL: 0.04, tolC: 0.04, tolH: 8,
          accessibilityLabel: "Change section tint", idPrefix: "selection-section-color",
          onSelect: { bridge.setSelectionSectionFill($0) }
        )
        let hidden = sec.is_hidden == true
        ChromeIconButton(
          icon: hidden ? .eye : .eyeOff, active: hidden, selectable: true,
          label: CanvasCopy.text(hidden ? "section.reveal" : "section.hide"),
          identifier: "selection-section-hidden", tooltipId: "selection.section.hidden"
        ) { bridge.setSelectionSectionHidden(!hidden) }
      }
      if let conn = connectorStyle {
        if textStyle != nil || inkStyle != nil || sectionStyle != nil { Divider().frame(height: 18) }
        connectorSection(connector: conn)
      }
      if let media = mediaStyle {
        if textStyle != nil || cardStyle != nil || inkStyle != nil || sectionStyle != nil || connectorStyle != nil {
          Divider().frame(height: 18)
        }
        mediaSection(media: media)
      }
      if let unfurl = linkUnfurlStyle {
        if textStyle != nil || cardStyle != nil || inkStyle != nil || sectionStyle != nil || connectorStyle != nil || mediaStyle != nil {
          Divider().frame(height: 18)
        }
        linkUnfurlSection(unfurl: unfurl)
      }
      if !isEditing && hasSelection {
        if selectedCount >= 2 {
          if hasStyleSection { Divider().frame(height: 18) }
          alignSection
        }
        if hasStyleSection || selectedCount >= 2 { Divider().frame(height: 18) }
        universalActionsSection
      }
    }
  }

  @ViewBuilder
  private func textSection(style: CanvasTextStyle) -> some View {
    ForEach(CanvasStyleSchema.shared.voices, id: \.id) { voice in
      let active = style.font == voice.id
      Button {
        tooltipCoordinator?.dismiss()
        bridge.setSelectionFont(voice.id)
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
      onSetTextSize: { bridge.setSelectedTextSize($0) },
      onAdjustSize: { bridge.adjustSelectionFontSize($0) }
    )

    Divider().frame(height: 18)

    ChromeIconButton(
      icon: .textAlignLeft, active: style.align == "left", selectable: true,
      label: "Align left", identifier: "selection-align-left", tooltipId: "selection.align.left"
    ) { bridge.setSelectionAlign("left") }
    ChromeIconButton(
      icon: .textAlignCenter, active: style.align == "center", selectable: true,
      label: "Align center", identifier: "selection-align-center", tooltipId: "selection.align.center"
    ) { bridge.setSelectionAlign("center") }
    ChromeIconButton(
      icon: .textAlignRight, active: style.align == "right", selectable: true,
      label: "Align right", identifier: "selection-align-right", tooltipId: "selection.align.right"
    ) { bridge.setSelectionAlign("right") }
    if let cardStyle {
      Divider().frame(height: 18)
      ChromeIconButton(icon: .alignTop, active: cardStyle.vertical_align == "top", selectable: true, label: "Align top", identifier: "selection-valign-top", tooltipId: "selection.valign.top") { bridge.setSelectionVerticalAlign("top") }
      ChromeIconButton(icon: .alignCenterV, active: cardStyle.vertical_align == "middle", selectable: true, label: "Align middle", identifier: "selection-valign-middle", tooltipId: "selection.valign.middle") { bridge.setSelectionVerticalAlign("middle") }
      ChromeIconButton(icon: .alignBottom, active: cardStyle.vertical_align == "bottom", selectable: true, label: "Align bottom", identifier: "selection-valign-bottom", tooltipId: "selection.valign.bottom") { bridge.setSelectionVerticalAlign("bottom") }
    }

    Divider().frame(height: 18)

    ChromeIconButton(
      icon: .moveH, active: style.sizing == "auto_width", selectable: true, dismissTooltip: false,
      label: review?.entry(id: "text_sizing.auto_width")?.template ?? "Auto width",
      identifier: "selection-sizing-auto_width", tooltipId: "selection.sizing.auto_width"
    ) { bridge.setSelectedTextSizing("auto_width") }
    ChromeIconButton(
      icon: .moveV, active: style.sizing == "auto_height", selectable: true, dismissTooltip: false,
      label: review?.entry(id: "text_sizing.auto_height")?.template ?? "Auto height",
      identifier: "selection-sizing-auto_height", tooltipId: "selection.sizing.auto_height"
    ) { bridge.setSelectedTextSizing("auto_height") }
    ChromeIconButton(
      icon: .scan, active: style.sizing == "fixed", selectable: true, dismissTooltip: false,
      label: review?.entry(id: "text_sizing.fixed")?.template ?? "Fixed size",
      identifier: "selection-sizing-fixed", tooltipId: "selection.sizing.fixed"
    ) { bridge.setSelectedTextSizing("fixed") }
  }

  @ViewBuilder
  private func cardSection(card: CanvasCardSurfaceStyle) -> some View {
    let presets = CanvasStyleSchema.shared.card_fill_presets ?? []
    let isTransparent = (card.fill?.a ?? 1) <= 0.01 && card.fill != nil
    let isDefaultNeutral = (card.fill?.a ?? 0) > 0.01 && (card.fill?.c ?? 1) < 0.01
    let hasOutline = (card.stroke_width ?? 0) > 0.01 && card.stroke_color != nil

    HStack(spacing: 4) {
      ForEach(presets) { preset in
        if preset.id == "none" {
          ChromeIconButton(
            icon: .ban, active: isTransparent,
            label: "No fill", identifier: "selection-card-fill-none", tooltipId: "selection.card_fill.none"
          ) { bridge.setSelectionCardFill(preset.light) }
        } else {
          let active: Bool =
            if preset.id == "default" {
              isDefaultNeutral
            } else if isTransparent || isDefaultNeutral {
              false
            } else {
              sameColor(preset.light, card.fill, tolL: 0.05, tolC: 0.04, tolH: 10, achromaticTol: 0.02)
            }
          Button {
            tooltipCoordinator?.dismiss()
            bridge.setSelectionCardFill(preset.light)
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

    ChromeIconButton(icon: .square, active: card.shape == "rect", selectable: true, label: "Rectangle", identifier: "selection-card-shape-rect", tooltipId: "selection.card_shape.rect") { bridge.setSelectionCardShape("rect") }
    ChromeIconButton(icon: .circle, active: card.shape == "ellipse", selectable: true, label: "Ellipse", identifier: "selection-card-shape-ellipse", tooltipId: "selection.card_shape.ellipse") { bridge.setSelectionCardShape("ellipse") }
    ChromeIconButton(icon: .diamond, active: card.shape == "diamond", selectable: true, label: "Diamond", identifier: "selection-card-shape-diamond", tooltipId: "selection.card_shape.diamond") { bridge.setSelectionCardShape("diamond") }

    Divider().frame(height: 18)

    ChromeIconButton(
      icon: .scan, active: hasOutline,
      label: hasOutline ? "Remove outline" : "Add outline",
      identifier: "selection-card-outline-toggle", tooltipId: "selection.card_outline.toggle"
    ) {
      if hasOutline {
        bridge.setSelectionCardStroke(nil, width: 0)
      } else {
        let accent = bridge.colors.first ?? OklchColor(l: 0.62, c: 0.19, h: 255, a: 1)
        bridge.setSelectionCardStroke(OklchColor(l: accent.l, c: accent.c, h: accent.h, a: 1), width: 2.5)
      }
    }
  }

  @ViewBuilder
  private func inkSection(ink: CanvasInkStyle) -> some View {
    swatchRow(
      current: ink.color,
      adaptForTheme: true,
      accessibilityLabel: "Recolor ink",
      idPrefix: "selection-ink-color",
      onSelect: { bridge.setSelectionInkColor($0) }
    )
    widthStepper(
      value: ink.base_width.map(Double.init),
      noun: "stroke",
      idKind: "ink",
      onAdjust: { bridge.adjustSelectionInkWidth($0) }
    )
  }

  @ViewBuilder
  private func connectorSection(connector: CanvasConnectorStyle) -> some View {
    let activeCaps = connectorCapPreset(connector)
    swatchRow(
      current: connector.color,
      tolL: 0.04, tolC: 0.04, tolH: 8,
      adaptForTheme: true,
      accessibilityLabel: "Recolor connector",
      idPrefix: "selection-connector-color",
      onSelect: { bridge.setSelectionConnectorColor($0) }
    )
    widthStepper(
      value: connector.width.map(Double.init),
      noun: "connector",
      idKind: "connector",
      onAdjust: { bridge.adjustSelectionConnectorWidth($0) }
    )

    Divider().frame(height: 18)

    ChromeIconButton(icon: .minus, active: activeCaps == "none", selectable: true, label: "No arrows", identifier: "selection-connector-caps-none", tooltipId: "selection.selection-connector-caps-none") { bridge.setSelectionConnectorCaps(startCap: "none", endCap: "none") }
    ChromeIconButton(icon: .arrowRight, active: activeCaps == "end", selectable: true, label: "End arrow", identifier: "selection-connector-caps-end", tooltipId: "selection.selection-connector-caps-end") { bridge.setSelectionConnectorCaps(startCap: "none", endCap: "arrow") }
    ChromeIconButton(icon: .moveH, active: activeCaps == "both", selectable: true, label: "Both arrows", identifier: "selection-connector-caps-both", tooltipId: "selection.selection-connector-caps-both") { bridge.setSelectionConnectorCaps(startCap: "arrow", endCap: "arrow") }

    Divider().frame(height: 18)

    ChromeIconButton(
      icon: .connector, active: connector.routing == "elbow", selectable: true,
      label: CanvasCopy.text("connector.routing_elbow"),
      identifier: "selection-connector-routing-elbow", tooltipId: "selection.connector.routing_elbow"
    ) { bridge.setSelectionConnectorRouting("elbow") }
    ChromeIconButton(
      icon: .lineStraight, active: connector.routing == "straight", selectable: true,
      label: CanvasCopy.text("connector.routing_straight"),
      identifier: "selection-connector-routing-straight", tooltipId: "selection.connector.routing_straight"
    ) { bridge.setSelectionConnectorRouting("straight") }
    ChromeIconButton(
      icon: .tag, label: "Edit Connector Label", tooltipLabel: "Edit connector label",
      identifier: "selection-edit-connector-label", tooltipId: "selection.connector.edit_label"
    ) { runAction("connector.edit_label") }
  }

  private func mediaSection(media: CanvasMediaStyle) -> some View {
    let canCrop = selectedCount == 1 && bridge.activeMediaLock != true
    let hasCrop = media.is_cropped != false
    return HStack(spacing: 4) {
      if canCrop {
        let label = CanvasCopy.text(media.is_cropping ? "media_style.done_cropping" : "media_style.crop")
        ChromeIconButton(
          icon: .crop, active: media.is_cropping,
          label: label, identifier: "selection-media-crop", tooltipId: "selection.selection-media-crop"
        ) { bridge.setMediaCropping(!media.is_cropping) }
      }
      if hasCrop {
        ChromeIconButton(
          icon: .rotateCcw,
          label: CanvasCopy.text("media_style.reset_crop"),
          identifier: "selection-media-crop-reset", tooltipId: "selection.selection-media-crop-reset"
        ) { bridge.resetSelectionMediaCrop() }
      }
      if canCrop || hasCrop {
        Divider().frame(height: 18)
      }
      mediaFrameButton("none", icon: .ban, copyId: "media_style.frame_none", current: media.frame)
      mediaFrameButton("subtle", icon: .square, copyId: "media_style.frame_subtle", current: media.frame)
      mediaFrameButton("photo", icon: .photoFrame, copyId: "media_style.frame_photo", current: media.frame)
    }
  }

  private func mediaFrameButton(_ id: String, icon: ContextIconName, copyId: String, current: String?) -> some View {
    ChromeIconButton(
      icon: icon, active: current == id,
      label: CanvasCopy.text(copyId),
      identifier: "selection-media-frame-\(id)", tooltipId: "selection.selection-media-frame-\(id)"
    ) { bridge.setSelectionMediaFrame(id) }
  }

  private func linkUnfurlSection(unfurl: CanvasLinkUnfurlStyle) -> some View {
    HStack(spacing: 4) {
      linkUnfurlSizeButton("small", copyId: "link_unfurl.size_small", fallback: "Small", tooltipId: "link_unfurl.size_small_tooltip", current: unfurl.size)
      linkUnfurlSizeButton("big", copyId: "link_unfurl.size_big", fallback: "Big", tooltipId: "link_unfurl.size_big_tooltip", current: unfurl.size)
    }
  }

  private func linkUnfurlSizeButton(_ id: String, copyId: String, fallback: String, tooltipId: String, current: String?) -> some View {
    let active = current == id
    let tooltip = CanvasCopy.text(tooltipId)
    return Button {
      tooltipCoordinator?.dismiss()
      bridge.setSelectionLinkUnfurlSize(id)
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

  private var alignSection: some View {
    let canDistribute = hasUnlockedSelection && selectedCount >= 3
    return HStack(spacing: 4) {
      alignButton(.alignLeft, label: "Align Left", action: "arrange.align_left", enabled: hasUnlockedSelection)
      alignButton(.alignCenterH, label: "Align Horizontal Centers", action: "arrange.align_center", enabled: hasUnlockedSelection)
      alignButton(.alignRight, label: "Align Right", action: "arrange.align_right", enabled: hasUnlockedSelection)
      alignButton(.alignTop, label: "Align Top", action: "arrange.align_top", enabled: hasUnlockedSelection)
      alignButton(.alignCenterV, label: "Align Vertical Centers", action: "arrange.align_middle", enabled: hasUnlockedSelection)
      alignButton(.alignBottom, label: "Align Bottom", action: "arrange.align_bottom", enabled: hasUnlockedSelection)
      alignButton(.distributeH, label: "Distribute Horizontally", action: "arrange.distribute_horizontal", enabled: canDistribute)
      alignButton(.distributeV, label: "Distribute Vertically", action: "arrange.distribute_vertical", enabled: canDistribute)
    }
  }

  private func alignButton(_ icon: ContextIconName, label: String, action: String, enabled: Bool) -> some View {
    let slug = action.replacingOccurrences(of: "arrange.", with: "").replacingOccurrences(of: "_", with: "-")
    return ChromeIconButton(
      icon: icon, iconSize: 16, enabled: enabled,
      label: label, identifier: "selection-arrange-\(slug)", tooltipId: "selection.\(action)"
    ) { runAction(action) }
  }

  @ViewBuilder
  private var universalActionsSection: some View {
    if hasMediaSelection {
      let isAllLocked = bridge.activeMediaLock == true
      ChromeIconButton(
        icon: isAllLocked ? .lockOpen : .lock, active: isAllLocked,
        label: isAllLocked ? "Unlock" : "Lock",
        accessibilityValue: isAllLocked ? "Locked" : "Unlocked",
        identifier: "selection-toggle-lock", tooltipId: "selection.toggle_lock", shortcut: "⇧⌘L"
      ) { runAction("arrange.toggle_lock") }
    }
    if hasAspectLockSelection {
      let isAllAspectLocked = bridge.activeAspectLock == true
      ChromeIconButton(
        icon: .proportions, active: isAllAspectLocked,
        label: isAllAspectLocked ? "Unlock aspect ratio" : "Lock aspect ratio",
        accessibilityValue: isAllAspectLocked ? "Locked" : "Unlocked",
        identifier: "selection-toggle-aspect-lock", tooltipId: "selection.toggle_aspect_lock"
      ) { runAction("arrange.toggle_aspect_lock") }
    }
    if overlay.can_group {
      ChromeIconButton(
        icon: .group, label: "Group Selection", identifier: "selection-group",
        tooltipId: "selection.group", shortcut: "⌘G"
      ) { runAction("arrange.group") }
    }
    if overlay.can_ungroup {
      ChromeIconButton(
        icon: .ungroup, label: "Ungroup Selection", identifier: "selection-ungroup",
        tooltipId: "selection.ungroup", shortcut: "⇧⌘G"
      ) { runAction("arrange.ungroup") }
    }

    ChromeIconButton(
      icon: .copy, enabled: hasUnlockedSelection, label: "Duplicate",
      identifier: "selection-duplicate", tooltipId: "selection.duplicate", shortcut: "⌘D"
    ) { runAction("edit.duplicate_selection") }
    ChromeIconButton(
      icon: .arrowUp, enabled: hasUnlockedSelection, label: "Bring to Front",
      identifier: "selection-bring-forward", tooltipId: "selection.bring_forward", shortcut: "⌘]"
    ) { runAction("arrange.bring_forward") }
    ChromeIconButton(
      icon: .arrowDown, enabled: hasUnlockedSelection, label: "Send to Back",
      identifier: "selection-send-backward", tooltipId: "selection.send_backward", shortcut: "⌘["
    ) { runAction("arrange.send_backward") }
    ChromeIconButton(
      icon: .trash, enabled: hasUnlockedSelection, tint: .red, label: "Delete",
      identifier: "selection-delete", tooltipId: "selection.delete", shortcut: "⌫"
    ) { runAction("edit.delete_selection") }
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
      ForEach(Array(bridge.colors.enumerated()), id: \.offset) { idx, swatch in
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
    ChromeIconButton(
      icon: .minus,
      label: "Decrease \(noun) width",
      tooltipLabel: "Thinner \(noun)",
      identifier: "selection-\(idKind)-width-minus",
      tooltipId: "selection.\(idKind)_width.minus"
    ) { onAdjust(-1.0) }

    Text(value.map { "\(Int($0.rounded()))" } ?? "Mixed")
      .font(.subheadline.weight(.medium).monospacedDigit())
      .opticalCapTrim(textStyle: .subheadline, weight: .medium)
      .foregroundStyle(.secondary)
      .lineLimit(1)
      .fixedSize(horizontal: true, vertical: false)
      .frame(minWidth: 24)
      .padding(.horizontal, 2)

    ChromeIconButton(
      icon: .plus,
      label: "Increase \(noun) width",
      tooltipLabel: "Thicker \(noun)",
      identifier: "selection-\(idKind)-width-plus",
      tooltipId: "selection.\(idKind)_width.plus"
    ) { onAdjust(1.0) }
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
    tolH: Float = 5,
    achromaticTol: Float = 0.005
  ) -> Bool {
    guard let b else { return false }
    guard abs(a.l - b.l) < tolL && abs(a.c - b.c) < tolC else { return false }
    if max(a.c, b.c) < achromaticTol { return true }
    let raw = abs(a.h - b.h).truncatingRemainder(dividingBy: 360)
    return min(raw, 360 - raw) < tolH
  }
}
