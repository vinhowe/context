import SwiftUI

/// Tactile press feedback + opaque hit region for iPad touch & Apple Pencil.
struct ConcentricBarButtonStyle: ButtonStyle {
  let active: Bool

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .padding(.horizontal, 12)
      .frame(minHeight: 36)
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

private struct BarButton: View {
  let systemImage: String
  let copyId: String
  let fallback: String
  var active = false
  var disabled = false
  let action: () -> Void

  var body: some View {
    Button(action: action) {
      HStack(spacing: 6) {
        Image(systemName: systemImage)
          .font(.body.weight(.medium))
        CopyText(id: copyId, fallback: fallback)
      }
    }
    .buttonStyle(ConcentricBarButtonStyle(active: active))
    .disabled(disabled)
    .opacity(disabled ? 0.38 : 1.0)
  }
}

/// Pure native SwiftUI shell over the headless Rust core (`crates/canvas-ffi`) and 120Hz Metal canvas.
@main
struct CanvasIPadApp: App {
  @Environment(\.scenePhase) private var scenePhase
  @State private var bridge = CanvasEngineBridge(boardId: "home")
  @State private var review = ReviewStore()

  var body: some Scene {
    WindowGroup {
      GeometryReader { geo in
        ZStack {
          MetalCanvasRepresentable(bridge: bridge)
            .ignoresSafeArea()

          CardLayoutOverlay(cards: bridge.renderedCards)

          if let session = bridge.editSession {
            let editW = max(session.screen_width, 240)
            let editH = max(session.screen_height, 130)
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
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                  .fill(Color(uiColor: .secondarySystemBackground))
                  .overlay(
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                      .strokeBorder(Color.primary.opacity(0.32), lineWidth: 1.5)
                  )
                  .shadow(color: .black.opacity(0.18), radius: 12, y: 4)
              )
              .offset(x: session.screen_x, y: session.screen_y)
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
            HStack {
              FloatingBar {
                CopyText(id: "app.title", fallback: "Canvas")
                  .fontWeight(.semibold)
                  .padding(.horizontal, 12)
                  .frame(height: 36)
                Divider().frame(height: 18)
                Button {
                  bridge.isPaletteOpen = true
                } label: {
                  HStack(spacing: 6) {
                    Image(systemName: "magnifyingglass")
                      .font(.body.weight(.medium))
                    if bridge.hasHardwareKeyboard {
                      Text("⌘K")
                        .font(.footnote.weight(.medium).monospaced())
                        .foregroundStyle(.secondary)
                    }
                  }
                }
                .buttonStyle(ConcentricBarButtonStyle(active: bridge.isPaletteOpen))
                Divider().frame(height: 18)
                HStack(spacing: 6) {
                  Circle()
                    .fill(bridge.syncStatus == .online ? Color.green : Color.secondary.opacity(0.4))
                    .frame(width: 7, height: 7)
                  Text(bridge.syncStatus == .online ? "Synced" : "Offline")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                  if !bridge.remotePeers.isEmpty {
                    Text("+\(bridge.remotePeers.count)")
                      .font(.caption.weight(.medium).monospacedDigit())
                      .padding(.horizontal, 6)
                      .padding(.vertical, 2)
                      .background(Color.primary.opacity(0.08), in: Capsule())
                  }
                }
                .padding(.horizontal, 10)
                .frame(height: 36)
              }

              Spacer()

              FloatingBar {
                BarButton(
                  systemImage: "hand.raised",
                  copyId: "toolbar.tool_select",
                  fallback: "Pan",
                  active: bridge.toolMode == .select
                ) {
                  bridge.setToolMode(.select)
                }

                BarButton(
                  systemImage: "pencil.tip",
                  copyId: "toolbar.tool_ink",
                  fallback: "Ink",
                  active: bridge.toolMode == .ink
                ) {
                  bridge.setToolMode(.ink)
                }

                BarButton(
                  systemImage: "eraser",
                  copyId: "toolbar.tool_eraser",
                  fallback: "Erase",
                  active: bridge.toolMode == .eraser
                ) {
                  bridge.setToolMode(.eraser)
                }

                Divider().frame(height: 18)

                BarButton(systemImage: "plus", copyId: "toolbar.add_card", fallback: "New Card") {
                  bridge.runAction(
                    id: "board.create_card",
                    viewportW: geo.size.width,
                    viewportH: geo.size.height
                  )
                }

                BarButton(
                  systemImage: "arrow.uturn.backward",
                  copyId: "toolbar.undo",
                  fallback: "Undo",
                  disabled: !bridge.canUndo
                ) {
                  bridge.undo()
                }
                .keyboardShortcut("z", modifiers: .command)

                BarButton(
                  systemImage: "arrow.uturn.forward",
                  copyId: "toolbar.redo",
                  fallback: "Redo",
                  disabled: !bridge.canRedo
                ) {
                  bridge.redo()
                }
                .keyboardShortcut("z", modifiers: [.command, .shift])
              }
            }
            .padding(.horizontal, 16)
            .padding(.top, 16)

            if bridge.toolMode == .ink || bridge.toolMode == .eraser {
              HStack {
                Spacer()
                ToolConfigBar(bridge: bridge)
              }
              .padding(.horizontal, 16)
            }

            Spacer()

            HStack {
              FloatingBar {
                Button {
                  bridge.resetCamera()
                } label: {
                  Text("\(bridge.zoomPercent)%")
                    .font(.subheadline.weight(.medium).monospacedDigit())
                    .foregroundStyle(.secondary)
                    .frame(minWidth: 68, minHeight: 36)
                    .padding(.horizontal, 6)
                    .contentShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                }
                .buttonStyle(.plain)
                .keyboardShortcut("0", modifiers: .command)
              }
              Spacer()

              HStack(spacing: 8) {
                #if DEBUG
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
                #endif

                ReviewFloatingTrigger(viewportSize: geo.size)
              }
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 16)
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
}
