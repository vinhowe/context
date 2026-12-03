import SwiftUI

/// Sculpted breathing top-bar Island Pods matching Web `CanvasToolbar.svelte` 1-to-1:
/// Left: free-floating 42pt 3D adaptive Context logo + single Board/Sync/Search pod (zero dividers).
/// Right: 2 breathing pods — [Presence + Zoom %] and [Undo + Redo].
struct CanvasTopBarView: View {
  @Environment(ReviewStore.self) private var review: ReviewStore?
  @Environment(CanvasTooltipCoordinator.self) private var tooltipCoordinator: CanvasTooltipCoordinator?

  let bridge: CanvasEngineBridge
  let session: BoardSessionController
  let viewportWidth: CGFloat
  var isTopDocked: Bool = false
  var onMeasureLeading: ((CGFloat) -> Void)? = nil
  var onMeasureTrailing: ((CGFloat) -> Void)? = nil

  private var isNarrow: Bool {
    viewportWidth < 560
  }

  private var isUltraNarrow: Bool {
    viewportWidth < 400
  }

  private var isCompactSync: Bool {
    isNarrow || (isTopDocked && viewportWidth < 960)
  }

  private var showSyncLabel: Bool {
    bridge.syncStatus != .online && !isCompactSync
  }

  private var syncVariant: String {
    bridge.syncStatus == .online ? "online" : "offline"
  }

  private var syncFallback: String {
    bridge.syncStatus == .online ? "Synced" : "Offline, queued locally"
  }

  private var resolvedSyncLabel: String {
    review?.entry(id: "status.sync")?.variants?[syncVariant] ?? syncFallback
  }

  var body: some View {
    HStack(spacing: isUltraNarrow ? 6 : 8) {
      HStack(spacing: isUltraNarrow ? 6 : 10) {
        if !isUltraNarrow {
          TopBarLogoView(logoBackdrop: bridge.logoBackdrop)
        }

        FloatingBar {
          Button {
            tooltipCoordinator?.dismiss()
            session.isBoardSwitcherOpen = true
          } label: {
            HStack(spacing: 6) {
              ContextIcon(.layers, size: 16)
              if !isNarrow {
                ClampedWidthLayout(maxWidth: 140) {
                  Text(session.currentBoardTitle)
                    .font(.subheadline.weight(.medium))
                    .opticalCapTrim(textStyle: .subheadline, weight: .medium)
                    .lineLimit(1)
                    .truncationMode(.tail)
                }
              }
            }
          }
          .buttonStyle(
            ConcentricBarButtonStyle(
              active: session.isBoardSwitcherOpen,
              horizontalPadding: isNarrow ? 0 : 10,
              minWidth: 36
            )
          )
          .accessibilityLabel(review?.entry(id: "boards.switcher_button")?.template ?? "Boards")
          .accessibilityIdentifier("topbar-boards")
          .canvasHoverTooltip(
            id: "topbar.boards",
            label: session.currentBoardTitle,
            placement: .bottomLeading
          )

          HStack(spacing: 6) {
            Circle()
              .fill(
                bridge.syncStatus == .online
                  ? DesignTokens.success.adaptive
                  : Color.secondary.opacity(0.45)
              )
              .frame(width: 7, height: 7)
            if showSyncLabel {
              CopyText(
                id: "status.sync",
                fallback: syncFallback,
                variant: syncVariant,
                textStyle: .subheadline,
                opticalCapTrim: true,
                exposeAccessibilityIdentifier: false
              )
              .foregroundStyle(.secondary)
              .lineLimit(1)
            }
          }
          .padding(.horizontal, showSyncLabel ? 8 : 6)
          .frame(height: 36)
          .accessibilityLabel(resolvedSyncLabel)
          .accessibilityIdentifier("topbar-sync-status")
          .canvasHoverTooltip(
            id: "topbar.sync",
            label: resolvedSyncLabel,
            placement: .bottomLeading
          )

          Button {
            tooltipCoordinator?.dismiss()
            bridge.isPaletteOpen = true
          } label: {
            ContextIcon(.search, size: 16)
          }
          .buttonStyle(
            ConcentricBarButtonStyle(
              active: bridge.isPaletteOpen,
              horizontalPadding: 0,
              minWidth: 36
            )
          )
          .accessibilityLabel("Command Palette")
          .accessibilityIdentifier("topbar-palette")
          .canvasHoverTooltip(
            id: "topbar.palette",
            label: "Command Palette",
            shortcut: "⌘K",
            placement: .bottomLeading
          )
        }
      }
      .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width in
        onMeasureLeading?(width)
      }

      Spacer(minLength: 8)

      HStack(spacing: isUltraNarrow ? 6 : 8) {
        FloatingBar {
          if !bridge.remotePeers.isEmpty && !isUltraNarrow {
            PresenceAvatarsView(peers: bridge.remotePeers, compact: isNarrow)
          }

          TopBarZoomButton(bridge: bridge, isUltraNarrow: isUltraNarrow)
        }

        FloatingBar {
          Button {
            tooltipCoordinator?.dismiss()
            bridge.undo()
          } label: {
            ContextIcon(.undo, size: 16)
          }
          .buttonStyle(ConcentricBarButtonStyle(active: false, horizontalPadding: 0, minWidth: 36))
          .disabled(!bridge.canUndo)
          .opacity(bridge.canUndo ? 1.0 : 0.38)
          .keyboardShortcut("z", modifiers: .command)
          .accessibilityLabel("Undo")
          .accessibilityIdentifier("topbar-undo")
          .canvasHoverTooltip(
            id: "topbar.undo",
            label: "Undo",
            shortcut: "⌘Z",
            placement: .bottom,
            enabled: bridge.canUndo
          )

          Button {
            tooltipCoordinator?.dismiss()
            bridge.redo()
          } label: {
            ContextIcon(.redo, size: 16)
          }
          .buttonStyle(ConcentricBarButtonStyle(active: false, horizontalPadding: 0, minWidth: 36))
          .disabled(!bridge.canRedo)
          .opacity(bridge.canRedo ? 1.0 : 0.38)
          .keyboardShortcut("z", modifiers: [.command, .shift])
          .accessibilityLabel("Redo")
          .accessibilityIdentifier("topbar-redo")
          .canvasHoverTooltip(
            id: "topbar.redo",
            label: "Redo",
            shortcut: "⇧⌘Z",
            placement: .bottomTrailing,
            enabled: bridge.canRedo
          )
        }
      }
      .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width in
        onMeasureTrailing?(width)
      }
    }
  }
}

/// Isolated leaf view so 15Hz backdrop luminance updates only touch the 42pt logo, never `CanvasTopBarView`.
private struct TopBarLogoView: View {
  let logoBackdrop: LogoBackdropState

  var body: some View {
    ContextLogo3DView(backdropLuminance: logoBackdrop.luminance) { rect in
      logoBackdrop.screenRect = rect
    }
  }
}

/// Isolated leaf button so throttled pinch-zoom `zoomPercent` ticks never invalidate `CanvasTopBarView`.
private struct TopBarZoomButton: View {
  @Environment(CanvasTooltipCoordinator.self) private var tooltipCoordinator: CanvasTooltipCoordinator?
  let bridge: CanvasEngineBridge
  let isUltraNarrow: Bool

  var body: some View {
    Button {
      tooltipCoordinator?.dismiss()
      bridge.resetCamera()
    } label: {
      CopyText(
        id: "toolbar.zoom_label",
        fallback: "\(bridge.zoomPercent)%",
        params: ["percent": "\(bridge.zoomPercent)"],
        textStyle: .subheadline,
        monospacedDigits: true,
        opticalCapTrim: true,
        exposeAccessibilityIdentifier: false
      )
      .foregroundStyle(.secondary)
    }
    .buttonStyle(
      ConcentricBarButtonStyle(
        active: false,
        horizontalPadding: isUltraNarrow ? 6 : 10,
        minWidth: isUltraNarrow ? 44 : 56
      )
    )
    .keyboardShortcut("0", modifiers: .command)
    .accessibilityLabel("Zoom \(bridge.zoomPercent) percent, tap to reset")
    .accessibilityIdentifier("topbar-zoom")
    .canvasHoverTooltip(
      id: "topbar.zoom",
      label: "Reset zoom",
      shortcut: "⌘0",
      placement: .bottomTrailing
    )
  }
}
