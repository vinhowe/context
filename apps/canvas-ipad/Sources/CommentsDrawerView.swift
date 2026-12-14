import SwiftUI

/// Floating right-side comments sidebar drawer with Open/Resolved/All filters, search, and jump-to-pin.
struct CommentsDrawerView: View {
  @Environment(ReviewStore.self) private var review: ReviewStore?

  let bridge: CanvasEngineBridge
  let viewportSize: CGSize

  @State private var searchQuery: String = ""

  private var searchPlaceholder: String {
    review?.entry(id: "comments.search_placeholder")?.template ?? "Search comments"
  }

  private var openCount: Int {
    bridge.commentThreads.filter { !$0.resolved }.count
  }

  private var resolvedCount: Int {
    bridge.commentThreads.filter(\.resolved).count
  }

  private var filteredThreads: [CanvasCommentThread] {
    CanvasCommentFormatting.filterThreads(
      bridge.commentThreads,
      filter: bridge.commentsFilter,
      query: searchQuery
    )
  }

  private var drawerWidth: CGFloat {
    min(336, max(280, viewportSize.width - 24))
  }

  var body: some View {
    HStack {
      Spacer(minLength: 0)
      VStack(spacing: 0) {
        headerBar
        Divider().opacity(0.5)
        filterControls
        Divider().opacity(0.5)
        threadList
      }
      .frame(width: drawerWidth)
      .frame(maxHeight: max(240, viewportSize.height - 148))
      .surfacePod(cornerRadius: DesignTokens.radiusPod)
      .padding(.top, 68)
      .padding(.bottom, 76)
      .padding(.trailing, viewportSize.width < 440 ? 12 : 16)
    }
    .frame(width: viewportSize.width, height: viewportSize.height, alignment: .topTrailing)
    .accessibilityIdentifier("comments-drawer")
  }

  private var headerBar: some View {
    HStack(spacing: 8) {
      CopyText(
        id: "comments.title",
        fallback: "Comments",
        textStyle: .subheadline,
        bold: true,
        exposeAccessibilityIdentifier: false
      )
      if openCount > 0 {
        Text("\(openCount)")
          .font(.caption2.weight(.medium).monospacedDigit())
          .foregroundStyle(.secondary)
          .padding(.horizontal, 6)
          .padding(.vertical, 2)
          .background(Color.primary.opacity(0.08), in: Capsule())
      }
      Spacer(minLength: 0)
      Button {
        bridge.runAction(
          id: "view.toggle_comments",
          viewportW: Double(viewportSize.width),
          viewportH: Double(viewportSize.height),
          source: .toolbar
        )
        bridge.refreshAllComments()
      } label: {
        ContextIcon(bridge.commentOverlay.comments_visible ? .eye : .eyeOff, size: 15)
          .frame(width: 30, height: 30)
      }
      .buttonStyle(NativeTapButtonStyle())
      .accessibilityLabel(bridge.commentOverlay.comments_visible ? "Hide pins" : "Show pins")

      if !bridge.isReadOnly {
        Button {
          bridge.setToolMode(.comment)
        } label: {
          ContextIcon(.plus, size: 15)
            .frame(width: 30, height: 30)
        }
        .buttonStyle(NativeTapButtonStyle())
        .accessibilityLabel("Comment")
      }

      Button {
        bridge.toggleCommentsDrawer(false)
      } label: {
        ContextIcon(.x, size: 15)
          .frame(width: 30, height: 30)
      }
      .buttonStyle(NativeTapButtonStyle())
      .accessibilityLabel("Close")
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 8)
  }

  private var filterControls: some View {
    VStack(spacing: 8) {
      HStack(spacing: 4) {
        filterTab(.open, label: "Open", count: openCount)
        filterTab(.resolved, label: "Resolved", count: resolvedCount)
        filterTab(.all, label: "All", count: bridge.commentThreads.count)
      }
      .padding(3)
      .background(Color.primary.opacity(0.06), in: RoundedRectangle(cornerRadius: 10, style: .continuous))

      HStack(spacing: 6) {
        ContextIcon(.search, size: 13)
          .foregroundStyle(.secondary)
        TextField(searchPlaceholder, text: $searchQuery)
          .font(.subheadline)
          .textFieldStyle(.plain)
      }
      .padding(.horizontal, 10)
      .frame(height: 32)
      .background(Color.primary.opacity(0.05), in: RoundedRectangle(cornerRadius: 9, style: .continuous))
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 10)
  }

  private func filterTab(_ mode: CanvasCommentFilterMode, label: String, count: Int) -> some View {
    let selected = bridge.commentsFilter == mode
    return Button {
      bridge.setCommentsFilter(mode)
    } label: {
      HStack(spacing: 4) {
        Text(label)
          .font(.caption.weight(.medium))
        Text("\(count)")
          .font(.caption2.monospacedDigit())
          .foregroundStyle(.secondary)
      }
      .frame(maxWidth: .infinity)
      .frame(height: 26)
      .background(
        selected ? Color(uiColor: .systemBackground) : Color.clear,
        in: RoundedRectangle(cornerRadius: 7, style: .continuous)
      )
    }
    .buttonStyle(NativeTapButtonStyle())
  }

  @ViewBuilder
  private var threadList: some View {
    if filteredThreads.isEmpty {
      VStack(spacing: 8) {
        ContextIcon(.messageSquare, size: 22)
          .foregroundStyle(.secondary)
          .padding(10)
          .background(Color.primary.opacity(0.06), in: Circle())
        Text(emptyTitle)
          .font(.subheadline.weight(.medium))
        if !bridge.isReadOnly && bridge.commentsFilter != .resolved {
          CopyText(
            id: "comments.empty_hint",
            fallback: "Press C and click anywhere on the canvas to pin a comment.",
            textStyle: .caption,
            exposeAccessibilityIdentifier: false
          )
          .foregroundStyle(.secondary)
          .multilineTextAlignment(.center)
          .padding(.horizontal, 16)
        }
      }
      .frame(maxWidth: .infinity, minHeight: 180)
      .padding(.vertical, 20)
    } else {
      ScrollView {
        LazyVStack(alignment: .leading, spacing: 0) {
          ForEach(Array(filteredThreads.enumerated()), id: \.element.id) { index, thread in
            if index > 0 {
              Divider().opacity(0.45)
            }
            threadRow(thread)
          }
        }
      }
    }
  }

  private var emptyTitle: String {
    switch bridge.commentsFilter {
    case .open: return "No open comments"
    case .resolved: return "No resolved comments"
    case .all: return "No comments yet"
    }
  }

  private func threadRow(_ thread: CanvasCommentThread) -> some View {
    let root = thread.messages.first
    let selected = bridge.activeCommentId == thread.node_id
    return HStack(alignment: .top, spacing: 10) {
      Button {
        bridge.openCommentThread(nodeId: thread.node_id, focusCamera: true)
      } label: {
        HStack(alignment: .top, spacing: 10) {
          ZStack {
            Circle()
              .fill(CanvasCommentFormatting.authorColor(hue: root?.author_hue ?? 210))
              .frame(width: 26, height: 26)
            if thread.resolved {
              ContextIcon(.check, size: 12, strokeWidth: 2.3)
                .foregroundStyle(.white)
            } else {
              Text(CanvasCommentFormatting.authorInitials(root?.author_name ?? "Comment"))
                .font(.system(size: 10, weight: .semibold))
                .foregroundStyle(.white)
            }
          }
          .padding(.top, 2)

          VStack(alignment: .leading, spacing: 3) {
            HStack {
              Text(root?.author_name ?? "Comment")
                .font(.caption.weight(.semibold))
                .foregroundStyle(.primary)
                .lineLimit(1)
              Spacer(minLength: 4)
              Text(CanvasCommentFormatting.relativeTime(timestampMs: thread.updated_at_ms))
                .font(.caption2)
                .foregroundStyle(.secondary)
            }
            if let body = root?.body {
              Text(body)
                .font(.caption)
                .foregroundStyle(.secondary)
                .lineLimit(2)
                .multilineTextAlignment(.leading)
            }
            HStack(spacing: 6) {
              if thread.reply_count > 0 {
                Text(thread.reply_count == 1 ? "1 reply" : "\(thread.reply_count) replies")
                  .font(.caption2.weight(.medium))
                  .foregroundStyle(.secondary)
                  .padding(.horizontal, 6)
                  .padding(.vertical, 2)
                  .background(Color.primary.opacity(0.06), in: Capsule())
              }
              if thread.anchor.boundNodeId != nil {
                HStack(spacing: 3) {
                  ContextIcon(.pin, size: 10)
                  CopyText(
                    id: "comments.anchored_to_node",
                    fallback: "Pinned to item",
                    textStyle: .caption2,
                    exposeAccessibilityIdentifier: false
                  )
                }
                .foregroundStyle(.secondary)
                .padding(.horizontal, 6)
                .padding(.vertical, 2)
                .background(Color.primary.opacity(0.06), in: Capsule())
              }
            }
            .padding(.top, 2)
          }
        }
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)

      if !bridge.isReadOnly {
        Button {
          bridge.setCommentResolved(nodeId: thread.node_id, resolved: !thread.resolved)
        } label: {
          ContextIcon(thread.resolved ? .rotateCcw : .checkCircle, size: 14)
            .foregroundStyle(.secondary)
            .frame(width: 28, height: 28)
        }
        .buttonStyle(NativeTapButtonStyle())
        .accessibilityLabel(thread.resolved ? "Reopen" : "Resolve")
      }
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 10)
    .background(selected ? Color.primary.opacity(0.07) : Color.clear)
  }
}
