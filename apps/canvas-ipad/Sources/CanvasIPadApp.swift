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
  @State private var bridge: CanvasEngineBridge
  @State private var review = ReviewStore()

  init() {
    CanvasFonts.registerAll()
    #if DEBUG
      DebugShotScenario.applyDefaultsIfRequested()
      _bridge = State(
        initialValue: CanvasEngineBridge(boardId: "home", enableSync: !DebugShotScenario.shouldDisableSync)
      )
    #else
      _bridge = State(initialValue: CanvasEngineBridge(boardId: "home"))
    #endif
  }

  var body: some Scene {
    WindowGroup {
      GeometryReader { geo in
        ZStack {
          MetalCanvasRepresentable(bridge: bridge)
            .ignoresSafeArea()

          SectionOverlayView(bridge: bridge)
          CardLayoutOverlay(cards: bridge.renderedCards)
          SelectionOverlayView(overlay: bridge.selectionOverlay, isEditing: bridge.editSession != nil)

          if let session = bridge.editSession {
            let isLoose = session.style.chrome == "loose"
            let z = max(session.zoom, 0.01)
            let extraW = session.style.sizing == "auto_width" ? 6.0 * z : 0.0
            let minLooseW = max(20.0, session.style.base_font_size) * z
            let editW = max(0.0, max(session.screen_width + extraW, isLoose ? minLooseW : 240.0 * z))
            let editH = max(0.0, isLoose ? session.screen_height : max(session.screen_height, 130.0 * z))
            let cornerR = isLoose ? 4.0 * z : 12.0 * z
            let originX = session.use_upright_lens
              ? session.screen_x + (session.screen_width - editW) * 0.5
              : session.screen_x
            let originY = session.use_upright_lens
              ? session.screen_y + (session.screen_height - editH) * 0.5
              : session.screen_y
            CanvasViewportOverlay(interactive: true) {
              NativeCardTextView(
                session: session,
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

          CanvasChromeOverlay(bridge: bridge, viewportSize: geo.size)

          if bridge.isPaletteOpen {
            CommandPaletteView(bridge: bridge, viewportSize: geo.size)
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
            DebugShotScenario.applyIfRequested(bridge: bridge, review: review, viewport: geo.size)
          #endif
        }
      }
      .environment(review)
      .task {
        #if DEBUG
          guard !DebugShotScenario.shouldDisableSync else { return }
        #endif
        await review.sync()
      }
      .onChange(of: scenePhase) { _, phase in
        if phase == .active {
          #if DEBUG
            guard !DebugShotScenario.shouldDisableSync else { return }
          #endif
          Task { await review.sync() }
        } else {
          bridge.clearPresence()
        }
      }
    }
  }
}
