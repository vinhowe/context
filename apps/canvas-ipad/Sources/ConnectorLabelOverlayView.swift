import SwiftUI

/// Mounts ONLY the active inline rename `TextField` when a FigJam Connector label is being edited.
/// Resting connector strokes and label pills are rendered by Metal (`DRAW_OP_RECT` + `DRAW_OP_GLYPH`).
struct ConnectorLabelOverlayView: View {
  let bridge: CanvasEngineBridge
  @State private var draftLabel: String = ""
  @State private var cancelledEdit: Bool = false
  @State private var didCommitEdit: Bool = false
  @FocusState private var isLabelFocused: Bool

  var body: some View {
    if let editingId = bridge.editingConnectorId,
      let conn = bridge.renderedConnectors.first(where: { $0.node_id == editingId })
    {
      CanvasViewportOverlay(interactive: true) {
        editingField(for: conn)
          .id(conn.node_id)
          .position(x: conn.mid_x, y: conn.mid_y)
      }
    }
  }

  private func commitEdit(for conn: CanvasVisibleConnector) {
    guard !cancelledEdit, !didCommitEdit else { return }
    didCommitEdit = true
    bridge.setConnectorLabel(nodeId: conn.node_id, label: draftLabel)
  }

  private func editingField(for conn: CanvasVisibleConnector) -> some View {
    let fontSize = CGFloat(max(10.0, 12.0 * conn.zoom))
    let placeholder = ReviewStore.entry(id: "connector.label_placeholder")?.template ?? "Label"
    return TextField(placeholder, text: $draftLabel)
      .font(.system(size: fontSize, weight: .medium))
      .multilineTextAlignment(.center)
      .focused($isLabelFocused)
      .padding(.horizontal, 8)
      .frame(minWidth: 84, minHeight: 26, maxHeight: 26)
      .fixedSize(horizontal: true, vertical: false)
      .background(
        RoundedRectangle(cornerRadius: 6, style: .continuous)
          .fill(Color(uiColor: .systemBackground))
      )
      .overlay(
        RoundedRectangle(cornerRadius: 6, style: .continuous)
          .strokeBorder(Color.primary, lineWidth: 1.5)
      )
      .accessibilityIdentifier("connector-label-editor")
      .onSubmit {
        commitEdit(for: conn)
      }
      .onKeyPress(.escape) {
        cancelledEdit = true
        draftLabel = conn.label ?? ""
        bridge.setEditingConnector(nil)
        isLabelFocused = false
        return .handled
      }
      .onAppear {
        cancelledEdit = false
        didCommitEdit = false
        draftLabel = conn.label ?? ""
        isLabelFocused = true
      }
      .onChange(of: isLabelFocused) { _, focused in
        if !focused && bridge.editingConnectorId == conn.node_id {
          commitEdit(for: conn)
        }
      }
      .onDisappear {
        commitEdit(for: conn)
      }
  }
}
