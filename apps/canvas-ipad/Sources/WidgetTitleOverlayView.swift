import SwiftUI

/// Mounts ONLY the active inline rename `TextField` when a widget header title pill is being edited.
/// Resting widget header pills are rendered directly by Metal (`DRAW_OP_RECT` + `DRAW_OP_GLYPH`).
struct WidgetTitleOverlayView: View {
  let bridge: CanvasEngineBridge
  @State private var draftTitle: String = ""
  @State private var titleSelection: TextSelection?
  @State private var cancelledEdit: Bool = false
  @State private var didCommitEdit: Bool = false
  @FocusState private var isTitleFocused: Bool

  var body: some View {
    if let editingId = bridge.editingWidgetTitleId,
      let widget = bridge.renderedWidgets.first(where: { $0.node_id == editingId })
    {
      CanvasViewportOverlay(interactive: true) {
        CanvasPinnedOriginLayout(origin: CGPoint(x: widget.screen_x, y: widget.screen_y - 28.0)) {
          editingTitleField(for: widget)
            .id(widget.node_id)
        }
      }
    }
  }

  private func initialTitle(for widget: CanvasRenderedWidget) -> String {
    let trimmed = widget.title?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    return trimmed.isEmpty ? widget.bundle_id : trimmed
  }

  private func commitEdit(for widget: CanvasRenderedWidget) {
    guard !cancelledEdit, !didCommitEdit else { return }
    didCommitEdit = true
    let trimmed = draftTitle.trimmingCharacters(in: .whitespacesAndNewlines)
    let hadCustom = !(widget.title?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true)
    if !hadCustom && trimmed == widget.bundle_id {
      bridge.setEditingWidgetTitle(nil)
      return
    }
    bridge.setWidgetTitle(nodeId: widget.node_id, title: trimmed)
  }

  private func editingTitleField(for widget: CanvasRenderedWidget) -> some View {
    let maxW = CGFloat(max(110.0, min(widget.screen_width, 280.0)))
    return TextField(widget.bundle_id, text: $draftTitle, selection: $titleSelection)
      .font(.system(size: 12, weight: .medium))
      .focused($isTitleFocused)
      .padding(.horizontal, 8)
      .frame(minWidth: 110, maxWidth: maxW, minHeight: 24, maxHeight: 24)
      .background(
        RoundedRectangle(cornerRadius: 6, style: .continuous)
          .fill(CanvasSurfaceColors.cardSurface)
      )
      .overlay(
        RoundedRectangle(cornerRadius: 6, style: .continuous)
          .strokeBorder(Color.primary, lineWidth: 1.5)
      )
      .accessibilityIdentifier("widget-title-editor")
      .onSubmit {
        commitEdit(for: widget)
      }
      .onKeyPress(.escape) {
        cancelledEdit = true
        draftTitle = initialTitle(for: widget)
        bridge.setEditingWidgetTitle(nil)
        isTitleFocused = false
        return .handled
      }
      .onAppear {
        cancelledEdit = false
        didCommitEdit = false
        draftTitle = initialTitle(for: widget)
        isTitleFocused = true
        Task { @MainActor in
          if !draftTitle.isEmpty {
            titleSelection = TextSelection(range: draftTitle.startIndex..<draftTitle.endIndex)
          }
        }
      }
      .onChange(of: isTitleFocused) { _, focused in
        if !focused && bridge.editingWidgetTitleId == widget.node_id {
          commitEdit(for: widget)
        }
      }
      .onDisappear {
        commitEdit(for: widget)
      }
  }
}
