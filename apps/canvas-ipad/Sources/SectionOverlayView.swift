import SwiftUI

/// Mounts ONLY the active inline rename `TextField` when a FigJam Section header is being edited.
/// Resting section surfaces and header pills are rendered by Metal (`DRAW_OP_RECT` + `DRAW_OP_GLYPH`).
struct SectionOverlayView: View {
  let bridge: CanvasEngineBridge
  @State private var draftTitle: String = ""
  @State private var titleSelection: TextSelection?
  @State private var cancelledEdit: Bool = false
  @State private var didCommitEdit: Bool = false
  @FocusState private var isTitleFocused: Bool

  var body: some View {
    if let editingId = bridge.editingSectionId,
      let sec = bridge.renderedSections.first(where: { $0.node_id == editingId })
    {
      CanvasViewportOverlay(interactive: true) {
        CanvasPinnedOriginLayout(origin: CGPoint(x: sec.header_x, y: sec.header_y)) {
          editingHeaderField(for: sec)
            .id(sec.node_id)
        }
      }
    }
  }

  private func commitEdit(for sec: CanvasVisibleSection) {
    guard !cancelledEdit, !didCommitEdit else { return }
    didCommitEdit = true
    bridge.setSectionTitle(nodeId: sec.node_id, title: draftTitle)
  }

  private func editingHeaderField(for sec: CanvasVisibleSection) -> some View {
    let fontSize = CGFloat(max(10.0, 12.0 * sec.zoom))
    let minW = CGFloat(max(110.0, sec.header_width))
    let h = CGFloat(max(0.0, sec.header_height))
    let placeholder = ReviewStore.entry(id: "toolbar.tool_section")?.template ?? "Section"
    return TextField(placeholder, text: $draftTitle, selection: $titleSelection)
      .font(.system(size: fontSize, weight: .medium))
      .focused($isTitleFocused)
      .padding(.horizontal, 8)
      .frame(minWidth: minW, minHeight: h, maxHeight: h)
      .background(
        RoundedRectangle(cornerRadius: 6, style: .continuous)
          .fill(CanvasSurfaceColors.cardSurface)
      )
      .overlay(
        RoundedRectangle(cornerRadius: 6, style: .continuous)
          .strokeBorder(Color.primary, lineWidth: 1.5)
      )
      .accessibilityIdentifier("section-title-editor")
      .onSubmit {
        commitEdit(for: sec)
      }
      .onKeyPress(.escape) {
        cancelledEdit = true
        draftTitle = sec.title
        bridge.setEditingSection(nil)
        isTitleFocused = false
        return .handled
      }
      .onAppear {
        cancelledEdit = false
        didCommitEdit = false
        draftTitle = sec.title
        isTitleFocused = true
        Task { @MainActor in
          if !draftTitle.isEmpty {
            titleSelection = TextSelection(range: draftTitle.startIndex..<draftTitle.endIndex)
          }
        }
      }
      .onChange(of: isTitleFocused) { _, focused in
        if !focused && bridge.editingSectionId == sec.node_id {
          commitEdit(for: sec)
        }
      }
      .onDisappear {
        commitEdit(for: sec)
      }
  }
}
