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
