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
  @State private var session = BoardSessionController()
  @State private var review = ReviewStore()

  init() {
    CanvasFonts.registerAll()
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
                let z = max(editSession.zoom, 0.2)
                let extraW = editSession.style.sizing == "auto_width" ? 28.0 * z : 0.0
                let editW = max(editSession.screen_width + extraW, isLoose ? 60.0 * z : 240.0 * z)
                let editH = max(editSession.screen_height, isLoose ? 32.0 * z : 130.0 * z)
                let cornerR = isLoose ? 4.0 * z : 12.0 * z
                let originX = editSession.use_upright_lens
                  ? editSession.screen_x + (editSession.screen_width - editW) * 0.5
                  : editSession.screen_x
                let originY = editSession.use_upright_lens
                  ? editSession.screen_y + (editSession.screen_height - editH) * 0.5
                  : editSession.screen_y
                ZStack(alignment: .topLeading) {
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
            }
            .id("\(bridge.boardId)-\(session.boardEpoch)")
          } else {
            emptyOfflineFallbackView
          }

          VStack(spacing: 8) {
            HStack {
              FloatingBar {
                CopyText(id: "app.title", fallback: "Canvas")
                  .fontWeight(.semibold)
                  .padding(.horizontal, 12)
                  .frame(height: 36)
                Divider().frame(height: 18)
                Button {
                  session.isBoardSwitcherOpen = true
                } label: {
                  HStack(spacing: 6) {
                    Image(systemName: "square.stack")
                      .font(.body.weight(.medium))
                    Text(session.currentBoardTitle)
                      .font(.subheadline.weight(.medium))
                      .lineLimit(1)
                      .frame(maxWidth: 160, alignment: .leading)
                  }
                }
                .buttonStyle(ConcentricBarButtonStyle(active: session.isBoardSwitcherOpen))
                .accessibilityLabel(review.text(id: "boards.switcher_button", fallback: "Boards"))
                Divider().frame(height: 18)
                Button {
                  session.bridge?.isPaletteOpen = true
                } label: {
                  HStack(spacing: 6) {
                    Image(systemName: "magnifyingglass")
                      .font(.body.weight(.medium))
                    if session.bridge?.hasHardwareKeyboard == true {
                      Text("⌘K")
                        .font(.footnote.weight(.medium).monospaced())
                        .foregroundStyle(.secondary)
                    }
                  }
                }
                .buttonStyle(ConcentricBarButtonStyle(active: session.bridge?.isPaletteOpen == true))
                .disabled(session.bridge == nil)
                .opacity(session.bridge == nil ? 0.38 : 1.0)
                Divider().frame(height: 18)
                HStack(spacing: 6) {
                  let isOnline = session.bridge?.syncStatus == .online
                  let peerCount = session.bridge?.remotePeers.count ?? 0
                  Circle()
                    .fill(isOnline ? Color.green : Color.secondary.opacity(0.4))
                    .frame(width: 7, height: 7)
                  Text(isOnline ? "Synced" : "Offline")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                  if peerCount > 0 {
                    Text("+\(peerCount)")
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

              if let bridge = session.bridge {
                ViewThatFits(in: .horizontal) {
                  toolBarContent(bridge: bridge, viewportSize: geo.size)
                  ScrollView(.horizontal, showsIndicators: false) {
                    toolBarContent(bridge: bridge, viewportSize: geo.size)
                  }
                }
              }
            }
            .padding(.horizontal, 16)
            .padding(.top, 16)

            if let noticeTitle = session.deletedNotice {
              deletedNoticeBanner(title: noticeTitle)
                .padding(.horizontal, 16)
            }

            if let bridge = session.bridge, bridge.toolMode == .ink || bridge.toolMode == .eraser {
              HStack {
                Spacer()
                ToolConfigBar(bridge: bridge)
              }
              .padding(.horizontal, 16)
            }

            Spacer()

            if let bridge = session.bridge,
              !bridge.selectionOverlay.selected_ids.isEmpty || bridge.editSession != nil
            {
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
              if let bridge = session.bridge {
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
              }
              Spacer()

              HStack(spacing: 8) {
                #if DEBUG
                  if let bridge = session.bridge {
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

                ReviewFloatingTrigger(viewportSize: geo.size)
              }
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 16)
          }

          if let bridge = session.bridge, bridge.isPaletteOpen {
            CommandPaletteView(bridge: bridge, session: session, viewportSize: geo.size)
          }

          if review.isCapturingRegion {
            RegionCaptureOverlay()
          }
        }
      }
      .environment(review)
      .sheet(isPresented: $session.isBoardSwitcherOpen) {
        BoardSwitcherView(session: session)
          .environment(review)
      }
      .task {
        async let reviewSync: Void = review.sync()
        async let workspaceBoot: Void = session.bootstrapWorkspace()
        _ = await (reviewSync, workspaceBoot)
      }
      .onChange(of: scenePhase) { _, phase in
        if phase == .active {
          Task { await review.sync() }
          Task { await session.refreshWorkspaceMetadata() }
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
          Text(session.emptyOfflineNotice ?? review.text(id: "boards.empty", fallback: "No boards match"))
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

  private func deletedNoticeBanner(title: String) -> some View {
    HStack(spacing: 8) {
      Image(systemName: "info.circle")
        .font(.subheadline.weight(.medium))
        .foregroundStyle(.secondary)
      CopyText(
        id: "boards.deleted_notice",
        fallback: "Active board was deleted. Switched to {title}.",
        textStyle: .subheadline,
        params: ["title": title]
      )
      .lineLimit(2)
      Button {
        session.deletedNotice = nil
      } label: {
        Image(systemName: "xmark")
          .font(.caption.weight(.semibold))
          .foregroundStyle(.secondary)
          .frame(width: 24, height: 24)
          .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 8)
    .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    .overlay(
      RoundedRectangle(cornerRadius: 12, style: .continuous)
        .strokeBorder(Color.primary.opacity(0.14), lineWidth: 1)
    )
    .shadow(color: .black.opacity(0.08), radius: 6, y: 2)
  }

  @ViewBuilder
  private func toolBarContent(bridge: CanvasEngineBridge, viewportSize: CGSize) -> some View {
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
