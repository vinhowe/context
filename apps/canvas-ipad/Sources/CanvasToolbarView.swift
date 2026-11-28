import SwiftUI

/// Tactile press feedback + opaque hit region for iPad touch & Apple Pencil.
struct ConcentricBarButtonStyle: ButtonStyle {
  let active: Bool
  var horizontalPadding: CGFloat = 12
  var minWidth: CGFloat = 0

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .padding(.horizontal, horizontalPadding)
      .frame(minWidth: minWidth, minHeight: 36)
      .foregroundStyle(active ? Color(uiColor: .systemBackground) : Color.primary)
      .background(
        active
          ? Color.primary
          : (configuration.isPressed ? Color.primary.opacity(0.12) : Color.clear),
        in: RoundedRectangle(cornerRadius: 8, style: .continuous)
      )
      .contentShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
      .opacity(configuration.isPressed && active ? 0.85 : 1.0)
  }
}

/// Concentric floating bar scaled for iPad touch targets (44pt total height):
/// uniform 4pt inset around 36pt controls (`R_inner = 8pt` -> `R_outer = 12pt`).
struct FloatingBar<Content: View>: View {
  @ViewBuilder let content: Content

  var body: some View {
    HStack(spacing: 4) {
      content
    }
    .padding(4)
    .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    .overlay(
      RoundedRectangle(cornerRadius: 12, style: .continuous)
        .strokeBorder(Color.primary.opacity(0.14), lineWidth: 1)
    )
    .contentShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
    .shadow(color: .black.opacity(0.08), radius: 6, y: 2)
  }
}

/// Slim split top bar: brand/search/sync on top-left, undo/redo/zoom on top-right.
/// Stays compact and overflow-free across landscape, portrait, and Split View widths.
struct CanvasTopBarView: View {
  let bridge: CanvasEngineBridge
  let viewportWidth: CGFloat

  private var isNarrow: Bool {
    viewportWidth < 560
  }

  var body: some View {
    HStack(spacing: 8) {
      FloatingBar {
        CopyText(id: "app.title", fallback: "Canvas")
          .fontWeight(.semibold)
          .padding(.horizontal, isNarrow ? 8 : 12)
          .frame(height: 36)

        Divider().frame(height: 18)

        Button {
          bridge.isPaletteOpen = true
        } label: {
          HStack(spacing: 6) {
            Image(systemName: "magnifyingglass")
              .font(.body.weight(.medium))
            if bridge.hasHardwareKeyboard && !isNarrow {
              Text("⌘K")
                .font(.footnote.weight(.medium).monospaced())
                .foregroundStyle(.secondary)
            }
          }
        }
        .buttonStyle(
          ConcentricBarButtonStyle(
            active: bridge.isPaletteOpen,
            horizontalPadding: bridge.hasHardwareKeyboard && !isNarrow ? 10 : 0,
            minWidth: 36
          )
        )
        .accessibilityLabel("Command Palette")
        .help("Command Palette (⌘K)")

        Divider().frame(height: 18)

        HStack(spacing: 6) {
          Circle()
            .fill(bridge.syncStatus == .online ? Color.green : Color.secondary.opacity(0.4))
            .frame(width: 7, height: 7)
          if !isNarrow {
            Text(bridge.syncStatus == .online ? "Synced" : "Offline")
              .font(.subheadline)
              .foregroundStyle(.secondary)
          }
          if !bridge.remotePeers.isEmpty {
            Text("+\(bridge.remotePeers.count)")
              .font(.caption.weight(.medium).monospacedDigit())
              .padding(.horizontal, 6)
              .padding(.vertical, 2)
              .background(Color.primary.opacity(0.08), in: Capsule())
          }
        }
        .padding(.horizontal, isNarrow ? 8 : 10)
        .frame(height: 36)
        .accessibilityLabel(bridge.syncStatus == .online ? "Synced" : "Offline")
      }

      Spacer(minLength: 8)

      FloatingBar {
        Button {
          bridge.undo()
        } label: {
          Image(systemName: "arrow.uturn.backward")
            .font(.body.weight(.medium))
        }
        .buttonStyle(ConcentricBarButtonStyle(active: false, horizontalPadding: 0, minWidth: 36))
        .disabled(!bridge.canUndo)
        .opacity(bridge.canUndo ? 1.0 : 0.38)
        .keyboardShortcut("z", modifiers: .command)
        .accessibilityLabel("Undo")
        .help("Undo (⌘Z)")

        Button {
          bridge.redo()
        } label: {
          Image(systemName: "arrow.uturn.forward")
            .font(.body.weight(.medium))
        }
        .buttonStyle(ConcentricBarButtonStyle(active: false, horizontalPadding: 0, minWidth: 36))
        .disabled(!bridge.canRedo)
        .opacity(bridge.canRedo ? 1.0 : 0.38)
        .keyboardShortcut("z", modifiers: [.command, .shift])
        .accessibilityLabel("Redo")
        .help("Redo (⇧⌘Z)")

        Divider().frame(height: 18)

        Button {
          bridge.resetCamera()
        } label: {
          Text("\(bridge.zoomPercent)%")
            .font(.subheadline.weight(.medium).monospacedDigit())
            .foregroundStyle(.secondary)
            .frame(minWidth: 56, minHeight: 36)
            .padding(.horizontal, 6)
            .contentShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
        }
        .buttonStyle(.plain)
        .keyboardShortcut("0", modifiers: .command)
        .accessibilityLabel("Zoom \(bridge.zoomPercent) percent, tap to reset")
        .help("Reset zoom to 100% (⌘0)")
      }
    }
  }
}

private struct DockToolButton: View {
  @Environment(ReviewStore.self) private var review: ReviewStore?

  let systemImage: String
  let copyId: String
  let fallback: String
  let shortcutHint: String?
  let tooltip: String
  var active = false
  var showKeyHint = false
  let action: () -> Void

  private var showCopyLabel: Bool {
    review?.reviewMode ?? false
  }

  var body: some View {
    Button(action: action) {
      ZStack(alignment: .bottomTrailing) {
        HStack(spacing: 6) {
          Image(systemName: systemImage)
            .font(.body.weight(.medium))
          if showCopyLabel {
            CopyText(id: copyId, fallback: fallback, textStyle: .subheadline)
          }
        }
        .frame(minWidth: showCopyLabel ? 0 : 40, minHeight: 36)

        if showKeyHint, !showCopyLabel, let hint = shortcutHint {
          Text(hint)
            .font(.system(size: 9, weight: .medium))
            .opacity(0.55)
            .padding(.trailing, 3)
            .padding(.bottom, 2)
        }
      }
    }
    .buttonStyle(
      ConcentricBarButtonStyle(
        active: active,
        horizontalPadding: showCopyLabel ? 10 : 0,
        minWidth: 40
      )
    )
    .accessibilityLabel(fallback)
    .accessibilityIdentifier("copy:\(copyId)")
    .help(tooltip)
  }
}

/// tldraw-style centered floating bottom tool dock with touch/Pencil friendly hit targets
/// and horizontal scroll fallback so it never clips even in narrow iPad Slide Over.
struct CanvasToolDockView: View {
  let bridge: CanvasEngineBridge
  let viewportSize: CGSize

  var body: some View {
    ViewThatFits(in: .horizontal) {
      dockContent
      ScrollView(.horizontal, showsIndicators: false) {
        dockContent
      }
    }
  }

  private var dockContent: some View {
    let showKeys = bridge.hasHardwareKeyboard
    return FloatingBar {
      DockToolButton(
        systemImage: "cursorarrow",
        copyId: "toolbar.tool_select",
        fallback: "Select",
        shortcutHint: "V",
        tooltip: "Select (V)",
        active: bridge.toolMode == .select,
        showKeyHint: showKeys
      ) {
        bridge.setToolMode(.select)
      }

      DockToolButton(
        systemImage: "lasso",
        copyId: "toolbar.tool_lasso",
        fallback: "Lasso",
        shortcutHint: "L",
        tooltip: "Lasso (L)",
        active: bridge.toolMode == .lasso,
        showKeyHint: showKeys
      ) {
        bridge.setToolMode(.lasso)
      }

      DockToolButton(
        systemImage: "hand.raised",
        copyId: "toolbar.tool_hand",
        fallback: "Hand",
        shortcutHint: "H",
        tooltip: "Hand / Pan (H)",
        active: bridge.toolMode == .hand,
        showKeyHint: showKeys
      ) {
        bridge.setToolMode(.hand)
      }

      DockToolButton(
        systemImage: "textformat",
        copyId: "toolbar.tool_text",
        fallback: "Text",
        shortcutHint: "T",
        tooltip: "Text (T)",
        active: bridge.toolMode == .text,
        showKeyHint: showKeys
      ) {
        bridge.setToolMode(.text)
      }

      DockToolButton(
        systemImage: "rectangle.dashed",
        copyId: "toolbar.tool_section",
        fallback: "Section",
        shortcutHint: nil,
        tooltip: "Section (Shift+S)",
        active: bridge.toolMode == .section,
        showKeyHint: showKeys
      ) {
        bridge.setToolMode(.section)
      }

      DockToolButton(
        systemImage: "arrow.turn.down.right",
        copyId: "toolbar.tool_connector",
        fallback: "Connect",
        shortcutHint: "A",
        tooltip: "Connector (A)",
        active: bridge.toolMode == .connector,
        showKeyHint: showKeys
      ) {
        bridge.setToolMode(.connector)
      }

      DockToolButton(
        systemImage: "pencil.tip",
        copyId: "toolbar.tool_ink",
        fallback: "Ink",
        shortcutHint: "P",
        tooltip: "Ink (P)",
        active: bridge.toolMode == .ink,
        showKeyHint: showKeys
      ) {
        bridge.setToolMode(.ink)
      }

      DockToolButton(
        systemImage: "eraser",
        copyId: "toolbar.tool_eraser",
        fallback: "Erase",
        shortcutHint: "E",
        tooltip: "Erase (E)",
        active: bridge.toolMode == .eraser,
        showKeyHint: showKeys
      ) {
        bridge.setToolMode(.eraser)
      }

      Divider().frame(height: 18)

      DockToolButton(
        systemImage: "plus",
        copyId: "toolbar.add_card",
        fallback: "New Card",
        shortcutHint: "S",
        tooltip: "New Card (S)",
        showKeyHint: showKeys
      ) {
        bridge.runAction(
          id: "board.create_card",
          viewportW: viewportSize.width,
          viewportH: viewportSize.height
        )
      }
    }
  }
}
