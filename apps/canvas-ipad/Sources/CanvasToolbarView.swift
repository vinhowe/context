import SwiftUI

/// Sculpted breathing top-bar Island Pods matching Web `CanvasToolbar.svelte` 1-to-1:
/// Left: free-floating 52pt 3D adaptive Context logo + single Board/Sync/Search pod (zero dividers).
/// Right: Presence pod (when peers are active) + [Undo + Redo] pod. Zoom sits in bottom-left.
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
              minWidth: 36,
              leadingIconOpticalInset: !isNarrow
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
          .padding(.leading, 2)
          .padding(.trailing, showSyncLabel ? 4 : 0)
          .frame(height: 36)
          .contentShape(Rectangle())
          .accessibilityLabel(resolvedSyncLabel)
          .accessibilityIdentifier("topbar-sync-status")
          .canvasHoverTooltip(
            id: "topbar.sync",
            label: resolvedSyncLabel,
            placement: .bottomLeading
          )

          ChromeIconButton(
            icon: .search, iconSize: 16, active: bridge.isPaletteOpen, horizontalPadding: 0, minWidth: 36,
            label: "Command Palette", identifier: "topbar-palette",
            tooltipId: "topbar.palette", tooltipPlacement: .bottomLeading, shortcut: "⌘K"
          ) { bridge.isPaletteOpen = true }
        }
      }
      .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width in
        onMeasureLeading?(width)
      }

      Spacer(minLength: 8)

      HStack(spacing: isUltraNarrow ? 6 : 8) {
        if !bridge.remotePeers.isEmpty && !isUltraNarrow {
          FloatingBar {
            PresenceAvatarsView(peers: bridge.remotePeers, compact: isNarrow)
          }
        }

        FloatingBar {
          if !bridge.isReadOnly {
            ChromeIconButton(
              icon: .messageSquare, iconSize: 16, active: bridge.toolMode == .comment, horizontalPadding: 0,
              minWidth: 36,
              label: "Comment", identifier: "topbar-comment-tool",
              tooltipId: "topbar.comment", tooltipPlacement: .bottom, shortcut: "C"
            ) {
              bridge.setToolMode(bridge.toolMode == .comment ? .select : .comment)
            }
          }

          Button {
            tooltipCoordinator?.dismiss()
            bridge.toggleCommentsDrawer()
          } label: {
            HStack(spacing: 5) {
              ContextIcon(bridge.isReadOnly ? .messageSquare : .inbox, size: 16)
              if bridge.commentOverlay.open_count > 0 {
                Text("\(bridge.commentOverlay.open_count)")
                  .font(.caption.weight(.semibold).monospacedDigit())
              }
            }
          }
          .buttonStyle(
            ConcentricBarButtonStyle(
              active: bridge.isCommentsDrawerOpen,
              horizontalPadding: bridge.commentOverlay.open_count > 0 ? 8 : 0,
              minWidth: 36
            )
          )
          .accessibilityLabel("Comments")
          .accessibilityIdentifier("topbar-comments-drawer")
          .canvasHoverTooltip(
            id: "topbar.comments_drawer",
            label: "Comments",
            placement: .bottom
          )
        }

        FloatingBar {
          ChromeIconButton(
            icon: .undo, iconSize: 16, enabled: bridge.canUndo, horizontalPadding: 0, minWidth: 36,
            label: "Undo", identifier: "topbar-undo",
            tooltipId: "topbar.undo", tooltipPlacement: .bottom, shortcut: "⌘Z"
          ) { bridge.undo() }
          .keyboardShortcut("z", modifiers: .command)

          ChromeIconButton(
            icon: .redo, iconSize: 16, enabled: bridge.canRedo, horizontalPadding: 0, minWidth: 36,
            label: "Redo", identifier: "topbar-redo",
            tooltipId: "topbar.redo", tooltipPlacement: .bottomTrailing, shortcut: "⇧⌘Z"
          ) { bridge.redo() }
          .keyboardShortcut("z", modifiers: [.command, .shift])
        }
      }
      .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width in
        onMeasureTrailing?(width)
      }
    }
  }
}

/// Isolated leaf view so 15Hz backdrop luminance updates only touch the 52pt logo, never `CanvasTopBarView`.
private struct TopBarLogoView: View {
  let logoBackdrop: LogoBackdropState

  var body: some View {
    ContextLogo3DView(backdropLuminance: logoBackdrop.luminance) { rect in
      logoBackdrop.screenRect = rect
    }
  }
}

/// Isolated bottom-left zoom percentage reset pill matching Web `CanvasChrome.svelte`
/// (PerfHud stacks above it; pinch-zoom `zoomPercent` ticks stay isolated to this leaf view).
struct CanvasZoomPillView: View {
  @Environment(CanvasTooltipCoordinator.self) private var tooltipCoordinator: CanvasTooltipCoordinator?

  let bridge: CanvasEngineBridge

  var body: some View {
    FloatingBar {
      ChromeIconButton(
        icon: .scan, tint: .secondary, horizontalPadding: 0, minWidth: 36,
        label: CanvasCopy.text("action.zoom_fit"), identifier: "topbar-zoom-fit",
        tooltipId: "topbar.zoom_fit", shortcut: "⇧1"
      ) { bridge.fitToContent() }
      .keyboardShortcut("1", modifiers: .shift)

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
      .buttonStyle(ConcentricBarButtonStyle(active: false, horizontalPadding: 10, minWidth: 54))
      .keyboardShortcut("0", modifiers: .command)
      .accessibilityLabel("Zoom \(bridge.zoomPercent) percent, tap to reset")
      .accessibilityIdentifier("topbar-zoom")
      .canvasHoverTooltip(
        id: "topbar.zoom",
        label: CanvasCopy.text("action.zoom_reset"),
        shortcut: "⌘0",
        placement: .top
      )
    }
  }
}

/// Calm floating pill shown when a non-empty board has zero nodes intersecting the viewport.
struct CanvasBackToContentPillView: View {
  @Environment(CanvasTooltipCoordinator.self) private var tooltipCoordinator: CanvasTooltipCoordinator?

  let bridge: CanvasEngineBridge

  var body: some View {
    FloatingBar {
      Button {
        tooltipCoordinator?.dismiss()
        bridge.fitToContent()
      } label: {
        HStack(spacing: 6) {
          ContextIcon(.scan, size: 14)
          CopyText(
            id: "canvas.back_to_content",
            fallback: "Back to content",
            textStyle: .subheadline,
            bold: true,
            opticalCapTrim: true,
            exposeAccessibilityIdentifier: false
          )
        }
      }
      .buttonStyle(ConcentricBarButtonStyle(active: false, horizontalPadding: 12, minWidth: 0))
      .accessibilityIdentifier("canvas-back-to-content")
      .canvasHoverTooltip(
        id: "canvas.back_to_content",
        label: CanvasCopy.text("action.zoom_fit"),
        shortcut: "⇧1",
        placement: .top
      )
    }
  }
}
