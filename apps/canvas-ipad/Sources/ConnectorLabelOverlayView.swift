import SwiftUI

/// Renders FigJam Connector mid-line labels projected by Rust, with inline editing and VoiceOver support.
struct ConnectorLabelOverlayView: View {
  let bridge: CanvasEngineBridge
  @State private var draftLabel: String = ""
  @FocusState private var isLabelFocused: Bool

  var body: some View {
    ZStack(alignment: .topLeading) {
      ForEach(bridge.renderedConnectors) { conn in
        let isEditing = bridge.editingConnectorId == conn.node_id
        if isEditing || (conn.label.map { !$0.isEmpty } ?? false) {
          connectorPill(for: conn, isEditing: isEditing)
            .position(x: conn.mid_x, y: conn.mid_y)
        }
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .ignoresSafeArea()
    .allowsHitTesting(bridge.editingConnectorId != nil)
  }

  @ViewBuilder
  private func connectorPill(for conn: CanvasVisibleConnector, isEditing: Bool) -> some View {
    if isEditing {
      editingField(for: conn)
    } else if let text = conn.label, !text.isEmpty {
      displayPill(for: conn, text: text)
    }
  }

  private func editingField(for conn: CanvasVisibleConnector) -> some View {
    let fontSize = CGFloat(max(10.0, 12.0 * conn.zoom))
    return TextField("Label", text: $draftLabel)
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
      .onSubmit {
        bridge.setConnectorLabel(nodeId: conn.node_id, label: draftLabel)
      }
      .onKeyPress(.escape) {
        bridge.editingConnectorId = nil
        return .handled
      }
      .onAppear {
        draftLabel = conn.label ?? ""
        isLabelFocused = true
      }
      .onChange(of: isLabelFocused) { _, focused in
        if !focused && bridge.editingConnectorId == conn.node_id {
          bridge.setConnectorLabel(nodeId: conn.node_id, label: draftLabel)
        }
      }
  }

  private func displayPill(for conn: CanvasVisibleConnector, text: String) -> some View {
    let fontSize = CGFloat(max(10.0, 12.0 * conn.zoom))
    let border: Color = conn.is_selected ? Color.primary : Color.primary.opacity(0.22)
    return Text(text)
      .font(.system(size: fontSize, weight: .medium))
      .foregroundStyle(Color.primary)
      .lineLimit(1)
      .padding(.horizontal, 8)
      .frame(minHeight: 24, maxHeight: 24)
      .background(
        RoundedRectangle(cornerRadius: 6, style: .continuous)
          .fill(Color(uiColor: .secondarySystemBackground))
      )
      .overlay(
        RoundedRectangle(cornerRadius: 6, style: .continuous)
          .strokeBorder(border, lineWidth: 1)
      )
      .accessibilityElement(children: .ignore)
      .accessibilityLabel("Connector: \(text)")
      .allowsHitTesting(false)
  }
}
