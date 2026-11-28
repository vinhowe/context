import SwiftUI

/// Pure native SwiftUI shell over the headless Rust core (`crates/canvas-ffi`) and 120Hz Metal canvas.
@main
struct CanvasIPadApp: App {
  @Environment(\.scenePhase) private var scenePhase
  @State private var bridge = CanvasEngineBridge(boardId: "home")
  @State private var review = ReviewStore()

  init() {
    CanvasFonts.registerAll()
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
                  Image(systemName: peer.is_agent ? "cpu" : "cursorarrow")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(accent)
                  Text(peer.display_name)
                    .font(.system(size: 10, weight: .medium))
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

          VStack(spacing: 8) {
            CanvasTopBarView(bridge: bridge, viewportWidth: geo.size.width)
              .padding(.horizontal, 16)
              .padding(.top, 12)

            Spacer()

            VStack(spacing: 8) {
              if bridge.toolMode == .ink || bridge.toolMode == .eraser {
                ToolConfigBar(bridge: bridge)
                  .padding(.horizontal, 16)
              }

              if !bridge.selectionOverlay.selected_ids.isEmpty || bridge.editSession != nil {
                SelectionBarView(
                  hasSelection: !bridge.selectionOverlay.selected_ids.isEmpty,
                  isEditing: bridge.editSession != nil,
                  canGroup: bridge.selectionOverlay.can_group,
                  canUngroup: bridge.selectionOverlay.can_ungroup,
                  textStyle: bridge.editSession?.style ?? bridge.selectionOverlay.active_text_style,
                  inkStyle: bridge.editSession == nil ? bridge.selectionOverlay.active_ink_style : nil,
                  sectionStyle: bridge.editSession == nil ? bridge.selectionOverlay.active_section_style : nil,
                  connectorStyle: bridge.editSession == nil ? bridge.selectionOverlay.active_connector_style : nil,
                  colors: bridge.colors,
                  onSetFont: { bridge.setSelectionFont($0) },
                  onSetAlign: { bridge.setSelectionAlign($0) },
                  onAdjustSize: { bridge.adjustSelectionFontSize($0) },
                  onToggleChrome: { bridge.toggleSelectionChrome() },
                  onSetInkColor: { bridge.setSelectionInkColor($0) },
                  onAdjustInkWidth: { bridge.adjustSelectionInkWidth($0) },
                  onSetSectionFill: { bridge.setSelectionSectionFill($0) },
                  onSetConnectorColor: { bridge.setSelectionConnectorColor($0) },
                  onAdjustConnectorWidth: { bridge.adjustSelectionConnectorWidth($0) },
                  onCycleConnectorCaps: { bridge.cycleSelectionConnectorCaps() },
                  onRunAction: { actionId in
                    bridge.runAction(
                      id: actionId,
                      viewportW: geo.size.width,
                      viewportH: geo.size.height
                    )
                  }
                )
                .padding(.horizontal, 16)
              }

              if geo.size.width >= 760 {
                ZStack {
                  #if DEBUG
                    HStack {
                      debugPerfPill
                      Spacer()
                    }
                  #endif

                  CanvasToolDockView(bridge: bridge, viewportSize: geo.size)

                  HStack {
                    Spacer()
                    ReviewFloatingTrigger(viewportSize: geo.size, compact: geo.size.width < 980)
                  }
                }
                .padding(.horizontal, 16)
              } else {
                VStack(spacing: 8) {
                  HStack {
                    Spacer()
                    ReviewFloatingTrigger(viewportSize: geo.size, compact: true)
                  }
                  CanvasToolDockView(bridge: bridge, viewportSize: geo.size)
                }
                .padding(.horizontal, 12)
              }
            }
            .padding(.bottom, 12)
          }

          if bridge.isPaletteOpen {
            CommandPaletteView(bridge: bridge, viewportSize: geo.size)
          }

          if review.isCapturingRegion {
            RegionCaptureOverlay()
          }
        }
      }
      .environment(review)
      .task {
        await review.sync()
      }
      .onChange(of: scenePhase) { _, phase in
        if phase == .active {
          Task { await review.sync() }
        }
      }
    }
  }

  #if DEBUG
    private var debugPerfPill: some View {
      FloatingBar {
        HStack(spacing: 8) {
          if bridge.isIdle {
            Text("idle")
              .foregroundStyle(.secondary)
          } else {
            Text("\(bridge.fps) fps")
            Text(String(format: "%.2f ms", bridge.rustPrepMs))
              .foregroundStyle(.secondary)
          }
        }
        .font(.footnote.weight(.medium).monospacedDigit())
        .padding(.horizontal, 10)
        .frame(height: 36)
      }
    }
  #endif
}
