import SwiftUI

/// Renders FigJam Section header pills projected by Rust, with inline rename on double-tap.
struct SectionOverlayView: View {
  let bridge: CanvasEngineBridge
  @State private var draftTitle: String = ""
  @State private var titleSelection: TextSelection?
  @State private var cancelledEdit: Bool = false
  @FocusState private var isTitleFocused: Bool

  var body: some View {
    ZStack(alignment: .topLeading) {
      ForEach(bridge.renderedSections) { sec in
        sectionHeader(for: sec)
          .offset(x: sec.header_x, y: sec.header_y)
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .ignoresSafeArea()
    .allowsHitTesting(bridge.editingSectionId != nil)
  }

  @ViewBuilder
  private func sectionHeader(for sec: CanvasVisibleSection) -> some View {
    if bridge.editingSectionId == sec.node_id {
      editingHeaderField(for: sec)
    } else {
      displayHeaderPill(for: sec)
    }
  }

  private func editingHeaderField(for sec: CanvasVisibleSection) -> some View {
    let fontSize = CGFloat(max(10.0, 12.0 * sec.zoom))
    let minW = CGFloat(max(110.0, sec.header_width))
    let h = CGFloat(sec.header_height)
    return TextField("Section", text: $draftTitle, selection: $titleSelection)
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
      .onSubmit {
        bridge.setSectionTitle(nodeId: sec.node_id, title: draftTitle)
      }
      .onKeyPress(.escape) {
        cancelledEdit = true
        draftTitle = sec.title
        bridge.editingSectionId = nil
        isTitleFocused = false
        return .handled
      }
      .onAppear {
        cancelledEdit = false
        draftTitle = sec.title
        isTitleFocused = true
        Task { @MainActor in
          if !draftTitle.isEmpty {
            titleSelection = TextSelection(range: draftTitle.startIndex..<draftTitle.endIndex)
          }
        }
      }
      .onChange(of: isTitleFocused) { _, focused in
        if !focused && !cancelledEdit && bridge.editingSectionId == sec.node_id {
          bridge.setSectionTitle(nodeId: sec.node_id, title: draftTitle)
        }
      }
  }

  private func displayHeaderPill(for sec: CanvasVisibleSection) -> some View {
    let fontSize = CGFloat(max(10.0, 12.0 * sec.zoom))
    let isNeutral = sec.fill.c < 0.01
    let tint = sec.fill.swiftUIColor
    let border: Color =
      sec.is_selected
      ? Color.primary
      : (isNeutral ? Color.primary.opacity(0.22) : tint.opacity(0.55))
    return Text(sec.title)
      .font(.system(size: fontSize, weight: .medium))
      .foregroundStyle(Color.primary)
      .lineLimit(1)
      .padding(.horizontal, 8)
      .frame(
        minWidth: CGFloat(sec.header_width),
        minHeight: CGFloat(sec.header_height),
        maxHeight: CGFloat(sec.header_height),
        alignment: .leading
      )
      .background(
        ZStack {
          RoundedRectangle(cornerRadius: 6, style: .continuous)
            .fill(CanvasSurfaceColors.cardSurface)
          if !isNeutral {
            RoundedRectangle(cornerRadius: 6, style: .continuous)
              .fill(tint.opacity(0.18))
          }
        }
      )
      .overlay(
        RoundedRectangle(cornerRadius: 6, style: .continuous)
          .strokeBorder(border, lineWidth: 1)
      )
      .allowsHitTesting(false)
  }
}
