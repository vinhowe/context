import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

/// Pins an unbounded canvas-space overlay (`SectionOverlayView`, `ConnectorLabelOverlayView`,
/// active card editor) strictly to the full-screen Metal viewport bounds so empty transparent regions
/// pass touches through to `CanvasMTKView` while active editors receive hits across their full bounds.
struct CanvasViewportOverlay<Content: View>: View {
  var interactive: Bool = false
  @ViewBuilder let content: Content

  var body: some View {
    Color.clear
      .allowsHitTesting(false)
      .ignoresSafeArea()
      .overlay(alignment: .topLeading) {
        ZStack(alignment: .topLeading) {
          content
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
      }
      .clipped()
      .allowsHitTesting(interactive)
  }
}

/// Places a single dynamically sized child at its exact top-leading viewport coordinate without
/// using `.offset(...)`, preserving layout/hit-test bounds inside `CanvasViewportOverlay`.
struct CanvasPinnedOriginLayout: Layout {
  let origin: CGPoint

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    proposal.replacingUnspecifiedDimensions()
  }

  func placeSubviews(
    in bounds: CGRect,
    proposal: ProposedViewSize,
    subviews: Subviews,
    cache: inout ()
  ) {
    let target = CGPoint(x: bounds.minX + origin.x, y: bounds.minY + origin.y)
    for subview in subviews {
      subview.place(at: target, anchor: .topLeading, proposal: .unspecified)
    }
  }
}

/// Pure native SwiftUI shell over the headless Rust core (`crates/canvas-ffi`) and 120Hz Metal canvas.
@main
struct CanvasIPadApp: App {
  @Environment(\.scenePhase) private var scenePhase
  @State private var session: BoardSessionController
  @State private var review = ReviewStore()
  @State private var mediaImport = MediaImportCoordinator()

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
    WindowGroup("Context") {
      GeometryReader { geo in
        ZStack {
          if let bridge = session.bridge {
            ZStack {
              MetalCanvasRepresentable(
                bridge: bridge,
                semanticTree: bridge.semanticTree,
                onDropProviders: { providers, pt in
                  mediaImport.bridge = bridge
                  mediaImport.handleDrop(
                    providers: providers,
                    screenPoint: pt,
                    viewportSize: geo.size,
                    review: review
                  )
                }
              )
                .ignoresSafeArea()

              SectionOverlayView(bridge: bridge)
              ConnectorLabelOverlayView(bridge: bridge)
              WidgetTitleOverlayView(bridge: bridge)
              WidgetOverlayView(bridge: bridge, viewportSize: geo.size)

              if let editSession = bridge.editSession {
                let isLoose = editSession.style.chrome == "loose"
                let isFixed = editSession.style.sizing == "fixed"
                let isAutoWidth = editSession.style.sizing == "auto_width"
                let z = max(editSession.zoom, 0.01)
                let extraW = isAutoWidth ? 6.0 * z : 0.0
                let nonLooseMinW = isFixed ? editSession.screen_width : 120.0 * z
                let minW = isLoose ? max(16.0, editSession.style.base_font_size) * z : nonLooseMinW
                let minH = (isLoose || isFixed) ? editSession.screen_height : 120.0 * z
                let baseW = max(0.0, max(editSession.screen_width + extraW, minW))
                let baseH = max(0.0, max(editSession.screen_height, minH))
                let editW = editSession.use_upright_lens ? max(baseW, 280.0) : baseW
                let editH = editSession.use_upright_lens ? max(baseH, 44.0) : baseH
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
                    viewportSize: geo.size,
                    onSplice: { nid, start, del, ins, caret in
                      bridge.applyTextSplice(
                        nodeId: nid,
                        start: start,
                        delLen: del,
                        insert: ins,
                        nextCaret: caret
                      )
                    },
                    onPan: { dx, dy in
                      bridge.pan(dx: dx, dy: dy)
                      bridge.refreshEditSession()
                    },
                    onClose: { bridge.endEditing() }
                  )
                  .frame(width: editW, height: editH)
                  .background(
                    RoundedRectangle(cornerRadius: cornerR, style: .continuous)
                      .fill(isLoose ? Color.clear : (editSession.fill?.swiftUIColor ?? CanvasSurfaceColors.cardSurface))
                      .overlay(
                        RoundedRectangle(cornerRadius: cornerR, style: .continuous)
                          .strokeBorder(
                            Color.primary.opacity(isLoose ? 0.30 : 0.32),
                            lineWidth: isLoose ? 1.0 : 1.5
                          )
                      )
                      .shadow(color: isLoose ? .clear : .black.opacity(0.18), radius: 12, y: 4)
                  )
                  .rotationEffect(
                    .radians(editSession.use_upright_lens ? 0 : editSession.rotation_rad),
                    anchor: .center
                  )
                  .position(x: originX + editW * 0.5, y: originY + editH * 0.5)
                }
              }

              CommentPinOverlayView(bridge: bridge, viewportSize: geo.size)

              CanvasChromeOverlay(
                bridge: bridge,
                session: session,
                viewportSize: geo.size,
                mediaImport: mediaImport
              )

              if bridge.isCommentsDrawerOpen && !bridge.isUiHidden {
                CommentsDrawerView(bridge: bridge, viewportSize: geo.size)
              }
            }
            .background(WindowHoverPresenceView(bridge: bridge).ignoresSafeArea())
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
          mediaImport.lastViewportSize = geo.size
          mediaImport.bridge = session.bridge
          #if DEBUG
            if let bridge = session.bridge {
              await DebugShotScenario.applyIfRequested(bridge: bridge, review: review, viewport: geo.size)
            }
          #endif
        }
        .onChange(of: session.boardEpoch) { _, _ in
          mediaImport.bridge = session.bridge
        }
      }
      .environment(review)
      .sheet(isPresented: $session.isBoardSwitcherOpen) {
        BoardSwitcherView(session: session)
          .environment(review)
      }
      .photosPicker(
        isPresented: $mediaImport.isPhotosPickerPresented,
        selection: $mediaImport.selectedPhotoItems,
        maxSelectionCount: 10,
        matching: .images,
        preferredItemEncoding: .current
      )
      .onChange(of: mediaImport.selectedPhotoItems) { _, items in
        mediaImport.bridge = session.bridge
        mediaImport.handlePickedPhotos(
          items,
          viewportSize: mediaImport.lastViewportSize,
          review: review
        )
      }
      .fileImporter(
        isPresented: $mediaImport.isFileImporterPresented,
        allowedContentTypes: [.image, .pdf],
        allowsMultipleSelection: true
      ) { result in
        mediaImport.bridge = session.bridge
        mediaImport.handleFileImport(
          result,
          viewportSize: mediaImport.lastViewportSize,
          review: review
        )
      }
      .sheet(item: $mediaImport.pdfRangePrompt) { prompt in
        PdfRangePromptSheet(prompt: prompt) { pages in
          mediaImport.bridge = session.bridge
          mediaImport.confirmPdfRange(prompt: prompt, pageIndices: pages, review: review)
        }
        .environment(review)
      }
      .task {
        #if DEBUG
          guard !DebugShotScenario.shouldDisableSync else { return }
        #endif
        review.perfContextProvider = { [weak session] in
          session?.bridge?.formatPerfIssueContext()
        }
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
          ContextIcon(.layers, size: 32, strokeWidth: 1.75)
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
