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
          ConnectorLabelOverlayView(bridge: bridge)
          CardLayoutOverlay(cards: bridge.renderedCards)
          SelectionOverlayView(overlay: bridge.selectionOverlay, isEditing: bridge.editSession != nil)

          if let session = bridge.editSession {
            let isLoose = session.style.chrome == "loose"
            let z = max(session.zoom, 0.2)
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

              Spacer(minLength: 8)

              ViewThatFits(in: .horizontal) {
                toolBarContent(viewportSize: geo.size)
                ScrollView(.horizontal, showsIndicators: false) {
                  toolBarContent(viewportSize: geo.size)
                }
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

            if !bridge.selectionOverlay.selected_ids.isEmpty || bridge.editSession != nil {
              let inlineEditing =
                bridge.editSession != nil || bridge.editingSectionId != nil || bridge.editingConnectorId != nil
              SelectionBarView(
                hasSelection: !bridge.selectionOverlay.selected_ids.isEmpty,
                selectedCount: bridge.selectionOverlay.selected_ids.count,
                isEditing: inlineEditing,
                canGroup: bridge.selectionOverlay.can_group,
                canUngroup: bridge.selectionOverlay.can_ungroup,
                textStyle: bridge.editSession?.style ?? bridge.selectionOverlay.active_text_style,
                inkStyle: inlineEditing ? nil : bridge.selectionOverlay.active_ink_style,
                sectionStyle: inlineEditing ? nil : bridge.selectionOverlay.active_section_style,
                connectorStyle: inlineEditing ? nil : bridge.selectionOverlay.active_connector_style,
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
                onEditConnectorLabel: {
                  bridge.runAction(
                    id: "connector.edit_label",
                    viewportW: geo.size.width,
                    viewportH: geo.size.height
                  )
                },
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

  @ViewBuilder
  private func toolBarContent(viewportSize: CGSize) -> some View {
    FloatingBar {
      BarButton(
        systemImage: "cursorarrow",
        copyId: "toolbar.tool_select",
        fallback: "Select",
        active: bridge.toolMode == .select
      ) {
        bridge.setToolMode(.select)
      }

      BarButton(
        systemImage: "lasso",
        copyId: "toolbar.tool_lasso",
        fallback: "Lasso",
        active: bridge.toolMode == .lasso
      ) {
        bridge.setToolMode(.lasso)
      }

      BarButton(
        systemImage: "hand.raised",
        copyId: "toolbar.tool_hand",
        fallback: "Hand",
        active: bridge.toolMode == .hand
      ) {
        bridge.setToolMode(.hand)
      }

      BarButton(
        systemImage: "textformat",
        copyId: "toolbar.tool_text",
        fallback: "Text",
        active: bridge.toolMode == .text
      ) {
        bridge.setToolMode(.text)
      }

      BarButton(
        systemImage: "rectangle.dashed",
        copyId: "toolbar.tool_section",
        fallback: "Section",
        active: bridge.toolMode == .section
      ) {
        bridge.setToolMode(.section)
      }

      BarButton(
        systemImage: "arrow.turn.down.right",
        copyId: "toolbar.tool_connector",
        fallback: "Connect",
        active: bridge.toolMode == .connector
      ) {
        bridge.setToolMode(.connector)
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
          viewportW: viewportSize.width,
          viewportH: viewportSize.height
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
}
