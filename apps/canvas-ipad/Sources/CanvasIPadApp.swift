import SwiftUI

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
            let extraW = session.style.sizing == "auto_width" ? 28.0 * z : 0.0
            let editW = max(session.screen_width + extraW, isLoose ? 60.0 * z : 240.0 * z)
            let editH = max(session.screen_height, isLoose ? 32.0 * z : 130.0 * z)
            let cornerR = isLoose ? 4.0 * z : 12.0 * z
            let originX = session.use_upright_lens
              ? session.screen_x + (session.screen_width - editW) * 0.5
              : session.screen_x
            let originY = session.use_upright_lens
              ? session.screen_y + (session.screen_height - editH) * 0.5
              : session.screen_y
            ZStack(alignment: .topLeading) {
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
                  .fill(isLoose ? Color.clear : Color(uiColor: .secondarySystemBackground))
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
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .ignoresSafeArea()
          }

          ZStack(alignment: .topLeading) {
            ForEach(bridge.remotePeers) { peer in
              if let x = peer.screen_x, let y = peer.screen_y {
                let accent = OklchColor(l: 0.62, c: 0.16, h: peer.hue).swiftUIColor
                HStack(spacing: 4) {
                  Image(systemName: "cursorarrow")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(accent)
                  HStack(spacing: 3) {
                    Image(systemName: peer.clientKindSymbol)
                      .font(.system(size: 9, weight: .semibold))
                    Text(peer.display_name)
                      .font(.system(size: 10, weight: .medium))
                  }
                  .foregroundStyle(.white)
                  .padding(.horizontal, 6)
                  .padding(.vertical, 2)
                  .background(accent, in: Capsule())
                }
                .offset(x: x, y: y)
                .allowsHitTesting(false)
              }
            }
          }
          .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
          .ignoresSafeArea()
          .allowsHitTesting(false)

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
