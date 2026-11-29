import SwiftUI

/// Pins an unbounded canvas-space overlay (`SelectionOverlayView`, `CardLayoutOverlay`,
/// `SectionOverlayView`, `PeerCursorsOverlay`, active card editor) strictly to the full-screen
/// Metal viewport bounds. `Color.clear` reports the exact proposed viewport size regardless of
/// how large any marquee, multi-select bounding box, zoomed card, or offscreen element grows,
/// preventing canvas-space geometry from ever inflating or shifting sibling chrome in the root `ZStack`.
struct CanvasViewportOverlay<Content: View>: View {
  var interactive: Bool = false
  @ViewBuilder let content: Content

  var body: some View {
    Color.clear
      .allowsHitTesting(false)
      .overlay(alignment: .topLeading) {
        ZStack(alignment: .topLeading) {
          content
        }
      }
      .clipped()
      .ignoresSafeArea()
      .allowsHitTesting(interactive)
  }
}

/// Pure native SwiftUI shell over the headless Rust core (`crates/canvas-ffi`) and 120Hz Metal canvas.
@main
struct CanvasIPadApp: App {
  @Environment(\.scenePhase) private var scenePhase
  @State private var session: BoardSessionController
  @State private var review = ReviewStore()

  init() {
    CanvasFonts.registerAll()
    #if DEBUG
      DebugShotScenario.applyDefaultsIfRequested()
      _session = State(
        initialValue: BoardSessionController(autoStartSync: !DebugShotScenario.shouldDisableSync)
      )
    #else
      _session = State(initialValue: BoardSessionController())
    #endif
  }

  var body: some Scene {
    WindowGroup {
      GeometryReader { geo in
        ZStack {
          if let bridge = session.bridge {
            ZStack {
              MetalCanvasRepresentable(bridge: bridge, semanticTree: bridge.semanticTree)
                .ignoresSafeArea()

              SectionOverlayView(bridge: bridge)
              ConnectorLabelOverlayView(bridge: bridge)
              CardLayoutOverlay(cards: bridge.renderedCards)
              WidgetOverlayView(bridge: bridge)
              SelectionOverlayView(
                overlay: bridge.selectionOverlay,
                isEditing: bridge.editSession != nil || bridge.activeWidget != nil
              )

              if let editSession = bridge.editSession {
                let isLoose = editSession.style.chrome == "loose"
                let z = max(editSession.zoom, 0.01)
                let extraW = editSession.style.sizing == "auto_width" ? 6.0 * z : 0.0
                let minLooseW = max(20.0, editSession.style.base_font_size) * z
                let editW = max(0.0, max(editSession.screen_width + extraW, isLoose ? minLooseW : 240.0 * z))
                let editH = max(0.0, isLoose ? editSession.screen_height : max(editSession.screen_height, 130.0 * z))
                let cornerR = isLoose ? 4.0 * z : 12.0 * z
                let originX = editSession.use_upright_lens
                  ? editSession.screen_x + (editSession.screen_width - editW) * 0.5
                  : editSession.screen_x
                let originY = editSession.use_upright_lens
                  ? editSession.screen_y + (editSession.screen_height - editH) * 0.5
                  : editSession.screen_y
                CanvasViewportOverlay(interactive: true) {
                  NativeCardTextView(
                    session: editSession,
                    onSplice: { nid, start, del, ins, caret in
                      bridge.applyTextSplice(
                        nodeId: nid,
                        start: start,
                        delLen: del,
                        insert: ins,
                        nextCaret: caret
                      )
                    },
                    onClose: { bridge.endEditing() }
                  )
                  .frame(width: editW, height: editH)
                  .background(
                    RoundedRectangle(cornerRadius: cornerR, style: .continuous)
                      .fill(isLoose ? Color.clear : CanvasSurfaceColors.cardSurface)
                      .overlay(
                        RoundedRectangle(cornerRadius: cornerR, style: .continuous)
                          .strokeBorder(
                            Color.primary.opacity(isLoose ? 0.30 : 0.32),
                            lineWidth: isLoose ? 1.0 : 1.5
                          )
                      )
                      .shadow(color: isLoose ? .clear : .black.opacity(0.18), radius: 12, y: 4)
                  )
                  .offset(x: originX, y: originY)
                }
              }

              PeerCursorsOverlay(peers: bridge.remotePeers)

              CanvasChromeOverlay(bridge: bridge, session: session, viewportSize: geo.size)
            }
            .id("\(bridge.boardId)-\(session.boardEpoch)")
          } else {
            emptyOfflineFallbackView
          }

          if let bridge = session.bridge, bridge.isPaletteOpen {
            CommandPaletteView(bridge: bridge, session: session, viewportSize: geo.size)
          }

          if review.isCapturingRegion {
            RegionCaptureOverlay()
          }

          if review.isRecordingVideo {
            VideoRecordingOverlayView()
          }
        }
        .frame(width: geo.size.width, height: geo.size.height)
        .task(id: geo.size) {
          #if DEBUG
            if let bridge = session.bridge {
              DebugShotScenario.applyIfRequested(bridge: bridge, review: review, viewport: geo.size)
            }
          #endif
        }
      }
      .environment(review)
      .sheet(isPresented: $session.isBoardSwitcherOpen) {
        BoardSwitcherView(session: session)
          .environment(review)
      }
      .task {
        #if DEBUG
          guard !DebugShotScenario.shouldDisableSync else { return }
        #endif
        async let reviewSync: Void = review.sync()
        async let workspaceBoot: Void = session.bootstrapWorkspace()
        _ = await (reviewSync, workspaceBoot)
      }
      .onChange(of: scenePhase) { _, phase in
        if phase == .active {
          #if DEBUG
            guard !DebugShotScenario.shouldDisableSync else { return }
          #endif
          Task { await review.sync() }
          Task { await session.refreshWorkspaceMetadata() }
        } else {
          session.bridge?.clearPresence()
        }
      }
    }
  }

  private var emptyOfflineFallbackView: some View {
    ZStack {
      Color(uiColor: .systemBackground)
        .ignoresSafeArea()
      VStack(spacing: 14) {
        if session.isRecovering {
          ProgressView()
            .controlSize(.regular)
          CopyText(id: "search.searching", fallback: "Searching boards...", textStyle: .body)
            .foregroundStyle(.secondary)
        } else {
          Image(systemName: "square.stack")
            .font(.largeTitle)
            .foregroundStyle(.secondary)
          Text(
            session.emptyOfflineNotice
              ?? (review.entry(id: "boards.empty")?.template ?? "No boards match")
          )
          .font(.body)
          .foregroundStyle(.secondary)
          .multilineTextAlignment(.center)
          .frame(maxWidth: 320)
          HStack(spacing: 10) {
            Button {
              session.isBoardSwitcherOpen = true
            } label: {
              CopyText(id: "boards.switcher_button", fallback: "Boards", textStyle: .subheadline)
                .fontWeight(.medium)
            }
            .buttonStyle(ConcentricBarButtonStyle(active: false))
            .overlay(
              RoundedRectangle(cornerRadius: 8, style: .continuous)
                .strokeBorder(Color.primary.opacity(0.16), lineWidth: 1)
            )

            Button {
              Task { await session.retryBoardRecovery() }
            } label: {
              CopyText(id: "boards.new_board", fallback: "New board", textStyle: .subheadline)
                .fontWeight(.medium)
            }
            .buttonStyle(ConcentricBarButtonStyle(active: true))
          }
        }
      }
      .padding(24)
    }
  }
}
