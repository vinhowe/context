import SwiftUI

/// Native SwiftUI floating thread viewer and composer anchored next to an active or draft comment pin.
struct CommentThreadPopoverView: View {
  @Environment(ReviewStore.self) private var review: ReviewStore?

  let bridge: CanvasEngineBridge
  let viewportSize: CGSize

  @State private var composerText: String = ""
  @State private var editingMessageId: String? = nil
  @State private var editDraft: String = ""
  @State private var reactionPickerMessageId: String? = nil
  @FocusState private var isComposerFocused: Bool

  private var addPlaceholder: String {
    review?.entry(id: "comments.add_placeholder")?.template ?? "Add a comment..."
  }

  private var replyPlaceholder: String {
    review?.entry(id: "comments.reply_placeholder")?.template ?? "Reply..."
  }

  private var editPlaceholder: String {
    review?.entry(id: "comments.edit")?.template ?? "Edit"
  }

  private var anchorPoint: CGPoint? {
    if let draft = bridge.draftCommentPin {
      return CGPoint(x: draft.screenX, y: draft.screenY)
    }
    if let thread = bridge.activeCommentThread {
      return CGPoint(x: thread.screen_x, y: thread.screen_y)
    }
    return nil
  }

  private var cardWidth: CGFloat {
    min(328, max(260, viewportSize.width - 24))
  }

  private var estimatedHeight: CGFloat {
    if bridge.draftCommentPin != nil { return 156 }
    let count = bridge.activeCommentThread?.messages.count ?? 1
    return min(410, CGFloat(150 + count * 78))
  }

  var body: some View {
    if let anchor = anchorPoint {
      let origin = CanvasCommentFormatting.popoverOrigin(
        anchor: anchor,
        viewport: viewportSize,
        size: CGSize(width: cardWidth, height: estimatedHeight)
      )
      VStack(spacing: 0) {
        if let draft = bridge.draftCommentPin {
          draftComposerContent(draft: draft)
        } else if let thread = bridge.activeCommentThread {
          threadContent(thread: thread)
        }
      }
      .frame(width: cardWidth)
      .surfacePod(cornerRadius: DesignTokens.radiusPod)
      .offset(x: origin.x, y: origin.y)
      .accessibilityIdentifier("comment-thread-popover")
      .onChange(of: bridge.draftCommentPin?.id) { _, next in
        composerText = ""
        editingMessageId = nil
        reactionPickerMessageId = nil
        if next != nil {
          isComposerFocused = true
        }
      }
      .onChange(of: bridge.activeCommentId) { _, _ in
        composerText = ""
        editingMessageId = nil
        reactionPickerMessageId = nil
      }
      .onAppear {
        if bridge.draftCommentPin != nil {
          isComposerFocused = true
        }
      }
    }
  }

  @ViewBuilder
  private func draftComposerContent(draft: DraftCommentPinState) -> some View {
    HStack(spacing: 8) {
      ContextIcon(.messageSquare, size: 14)
        .foregroundStyle(.secondary)
      CopyText(
        id: "action.tool_comment",
        fallback: "Comment",
        textStyle: .footnote,
        bold: true,
        exposeAccessibilityIdentifier: false
      )
      if draft.anchoredNodeId != nil {
        CopyText(
          id: "comments.anchored_to_node",
          fallback: "Pinned to item",
          textStyle: .caption2,
          exposeAccessibilityIdentifier: false
        )
        .foregroundStyle(.secondary)
        .padding(.horizontal, 6)
        .padding(.vertical, 2)
        .background(Color.primary.opacity(0.07), in: Capsule())
      }
      Spacer(minLength: 0)
      Button {
        bridge.closeCommentPopover()
      } label: {
        ContextIcon(.x, size: 13)
          .frame(width: 26, height: 26)
      }
      .buttonStyle(NativeTapButtonStyle())
      .accessibilityLabel("Cancel")
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 8)

    Divider().opacity(0.5)

    VStack(spacing: 10) {
      TextField(addPlaceholder, text: $composerText, axis: .vertical)
        .font(.subheadline)
        .lineLimit(2...5)
        .focused($isComposerFocused)
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
        .background(
          Color.primary.opacity(0.05),
          in: RoundedRectangle(cornerRadius: 10, style: .continuous)
        )
        .onSubmit {
          submitDraft()
        }
        .accessibilityIdentifier("comment-composer-input")

      HStack(spacing: 8) {
        Spacer(minLength: 0)
        Button {
          bridge.closeCommentPopover()
        } label: {
          CopyText(
            id: "comments.cancel",
            fallback: "Cancel",
            textStyle: .footnote,
            exposeAccessibilityIdentifier: false
          )
          .padding(.horizontal, 10)
          .frame(height: 28)
        }
        .buttonStyle(NativeTapButtonStyle())

        Button {
          submitDraft()
        } label: {
          CopyText(
            id: "comments.post",
            fallback: "Post",
            textStyle: .footnote,
            bold: true,
            exposeAccessibilityIdentifier: false
          )
          .foregroundStyle(Color(uiColor: .systemBackground))
          .padding(.horizontal, 12)
          .frame(height: 28)
          .background(
            Color.primary.opacity(composerText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? 0.25 : 1.0),
            in: RoundedRectangle(cornerRadius: 8, style: .continuous)
          )
        }
        .buttonStyle(NativeTapButtonStyle())
        .disabled(composerText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        .accessibilityIdentifier("comment-composer-submit")
      }
    }
    .padding(12)
  }

  @ViewBuilder
  private func threadContent(thread: CanvasCommentThread) -> some View {
    let totalCount = bridge.commentOverlay.open_count + bridge.commentOverlay.resolved_count
    HStack(spacing: 4) {
      if totalCount > 1 {
        Button {
          bridge.navigateCommentThread(direction: -1)
        } label: {
          ContextIcon(.chevronLeft, size: 14)
            .frame(width: 28, height: 28)
        }
        .buttonStyle(NativeTapButtonStyle())
        .accessibilityLabel("Previous comment")

        Button {
          bridge.navigateCommentThread(direction: 1)
        } label: {
          ContextIcon(.chevronRight, size: 14)
            .frame(width: 28, height: 28)
        }
        .buttonStyle(NativeTapButtonStyle())
        .accessibilityLabel("Next comment")
      }

      if thread.resolved {
        HStack(spacing: 4) {
          ContextIcon(.checkCircle, size: 12)
          CopyText(
            id: "comments.resolved_badge",
            fallback: "Resolved",
            textStyle: .caption2,
            exposeAccessibilityIdentifier: false
          )
        }
        .foregroundStyle(.secondary)
        .padding(.horizontal, 7)
        .padding(.vertical, 3)
        .background(Color.primary.opacity(0.07), in: Capsule())
      } else if thread.anchor.boundNodeId != nil {
        HStack(spacing: 4) {
          ContextIcon(.pin, size: 11)
          CopyText(
            id: "comments.anchored_to_node",
            fallback: "Pinned to item",
            textStyle: .caption2,
            exposeAccessibilityIdentifier: false
          )
        }
        .foregroundStyle(.secondary)
        .padding(.horizontal, 7)
        .padding(.vertical, 3)
        .background(Color.primary.opacity(0.07), in: Capsule())
      }

      Spacer(minLength: 0)

      if !bridge.isReadOnly {
        Button {
          bridge.setCommentResolved(nodeId: thread.node_id, resolved: !thread.resolved)
        } label: {
          ContextIcon(thread.resolved ? .rotateCcw : .checkCircle, size: 14)
            .frame(width: 28, height: 28)
        }
        .buttonStyle(NativeTapButtonStyle())
        .accessibilityLabel(thread.resolved ? "Reopen" : "Resolve")
        .accessibilityIdentifier("comment-resolve-button")

        Button {
          bridge.deleteCommentThread(nodeId: thread.node_id)
        } label: {
          ContextIcon(.trash, size: 14)
            .frame(width: 28, height: 28)
        }
        .buttonStyle(NativeTapButtonStyle())
        .accessibilityLabel("Delete thread")
      }

      Button {
        bridge.closeCommentPopover()
      } label: {
        ContextIcon(.x, size: 14)
          .frame(width: 28, height: 28)
      }
      .buttonStyle(NativeTapButtonStyle())
      .accessibilityLabel("Close")
    }
    .padding(.horizontal, 8)
    .padding(.vertical, 6)

    Divider().opacity(0.5)

    ViewThatFits(in: .vertical) {
      VStack(alignment: .leading, spacing: 0) {
        ForEach(Array(thread.messages.enumerated()), id: \.element.id) { index, msg in
          if index > 0 {
            Divider().opacity(0.45)
          }
          messageRow(thread: thread, message: msg)
        }
      }

      ScrollView {
        LazyVStack(alignment: .leading, spacing: 0) {
          ForEach(Array(thread.messages.enumerated()), id: \.element.id) { index, msg in
            if index > 0 {
              Divider().opacity(0.45)
            }
            messageRow(thread: thread, message: msg)
          }
        }
      }
      .frame(height: min(290, viewportSize.height * 0.42))
    }

    Divider().opacity(0.5)

    if !bridge.isReadOnly {
      HStack(spacing: 8) {
        TextField(replyPlaceholder, text: $composerText, axis: .vertical)
          .font(.subheadline)
          .lineLimit(1...4)
          .focused($isComposerFocused)
          .onSubmit {
            submitReply(nodeId: thread.node_id)
          }
          .accessibilityIdentifier("comment-reply-input")

        Button {
          submitReply(nodeId: thread.node_id)
        } label: {
          ContextIcon(.send, size: 13)
            .foregroundStyle(Color(uiColor: .systemBackground))
            .frame(width: 28, height: 28)
            .background(
              Color.primary.opacity(composerText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? 0.25 : 1.0),
              in: RoundedRectangle(cornerRadius: 8, style: .continuous)
            )
        }
        .buttonStyle(NativeTapButtonStyle())
        .disabled(composerText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        .accessibilityLabel("Reply")
      }
      .padding(.horizontal, 10)
      .padding(.vertical, 8)
    } else {
      HStack {
        CopyText(
          id: "comments.view_only_hint",
          fallback: "View-only board",
          textStyle: .caption,
          exposeAccessibilityIdentifier: false
        )
        .foregroundStyle(.secondary)
        Spacer(minLength: 0)
      }
      .padding(.horizontal, 12)
      .padding(.vertical, 8)
    }
  }

  @ViewBuilder
  private func messageRow(thread: CanvasCommentThread, message: CanvasCommentMessage) -> some View {
    HStack(alignment: .top, spacing: 8) {
      ZStack {
        Circle()
          .fill(CanvasCommentFormatting.authorColor(hue: message.author_hue))
          .frame(width: 24, height: 24)
        Text(CanvasCommentFormatting.authorInitials(message.author_name))
          .font(.system(size: 10, weight: .semibold))
          .foregroundStyle(.white)
      }
      .padding(.top, 2)

      VStack(alignment: .leading, spacing: 4) {
        HStack(spacing: 6) {
          Text(message.author_name)
            .font(.caption.weight(.semibold))
            .lineLimit(1)
          Text(CanvasCommentFormatting.relativeTime(timestampMs: message.created_at_ms))
            .font(.caption2)
            .foregroundStyle(.secondary)
          if message.edited_at_ms != nil {
            CopyText(
              id: "comments.edited_badge",
              fallback: "Edited",
              textStyle: .caption2,
              exposeAccessibilityIdentifier: false
            )
            .foregroundStyle(.secondary)
          }
          Spacer(minLength: 0)
          if !bridge.isReadOnly && editingMessageId != message.id {
            Button {
              reactionPickerMessageId = reactionPickerMessageId == message.id ? nil : message.id
            } label: {
              ContextIcon(.plus, size: 12)
                .foregroundStyle(.secondary)
                .frame(width: 24, height: 24)
            }
            .buttonStyle(NativeTapButtonStyle())
            .accessibilityLabel("Add reaction")

            if message.is_mine {
              Button {
                editingMessageId = message.id
                editDraft = message.body
                reactionPickerMessageId = nil
              } label: {
                ContextIcon(.pencil, size: 12)
                  .foregroundStyle(.secondary)
                  .frame(width: 24, height: 24)
              }
              .buttonStyle(NativeTapButtonStyle())
              .accessibilityLabel("Edit")

              Button {
                bridge.deleteCommentMessage(nodeId: thread.node_id, messageId: message.id)
              } label: {
                ContextIcon(.trash, size: 12)
                  .foregroundStyle(.secondary)
                  .frame(width: 24, height: 24)
              }
              .buttonStyle(NativeTapButtonStyle())
              .accessibilityLabel("Delete")
            }
          }
        }

        if editingMessageId == message.id {
          TextField(editPlaceholder, text: $editDraft, axis: .vertical)
            .font(.subheadline)
            .lineLimit(2...5)
            .padding(8)
            .background(Color.primary.opacity(0.05), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
          HStack(spacing: 6) {
            Spacer(minLength: 0)
            Button {
              editingMessageId = nil
            } label: {
              CopyText(
                id: "comments.cancel",
                fallback: "Cancel",
                textStyle: .caption,
                exposeAccessibilityIdentifier: false
              )
            }
            .buttonStyle(NativeTapButtonStyle())
            Button {
              let trimmed = editDraft.trimmingCharacters(in: .whitespacesAndNewlines)
              if !trimmed.isEmpty {
                bridge.editCommentMessage(nodeId: thread.node_id, messageId: message.id, body: trimmed)
              }
              editingMessageId = nil
            } label: {
              CopyText(
                id: "comments.save",
                fallback: "Save",
                textStyle: .caption,
                bold: true,
                exposeAccessibilityIdentifier: false
              )
            }
            .buttonStyle(NativeTapButtonStyle())
          }
        } else {
          Text(message.body)
            .font(.subheadline)
            .fixedSize(horizontal: false, vertical: true)
        }

        if !message.reactions.isEmpty {
          HStack(spacing: 6) {
            ForEach(message.reactions, id: \.emoji) { rx in
              Button {
                bridge.toggleCommentReaction(nodeId: thread.node_id, messageId: message.id, emoji: rx.emoji)
              } label: {
                HStack(spacing: 4) {
                  Text(rx.emoji)
                    .font(.caption)
                  Text("\(rx.count)")
                    .font(.caption2.weight(.medium).monospacedDigit())
                }
                .padding(.horizontal, 7)
                .frame(height: 24)
                .background(
                  rx.reacted_by_me ? Color.primary.opacity(0.12) : Color.primary.opacity(0.05),
                  in: Capsule()
                )
                .overlay(
                  Capsule()
                    .strokeBorder(rx.reacted_by_me ? Color.primary.opacity(0.35) : Color.primary.opacity(0.12), lineWidth: 1)
                )
              }
              .buttonStyle(NativeTapButtonStyle())
              .disabled(bridge.isReadOnly)
            }
          }
          .padding(.top, 2)
        }

        if reactionPickerMessageId == message.id && !bridge.isReadOnly {
          HStack(spacing: 4) {
            ForEach(CanvasCommentFormatting.quickReactions, id: \.self) { emoji in
              Button {
                bridge.toggleCommentReaction(nodeId: thread.node_id, messageId: message.id, emoji: emoji)
                reactionPickerMessageId = nil
              } label: {
                Text(emoji)
                  .font(.caption)
                  .frame(width: 26, height: 26)
              }
              .buttonStyle(NativeTapButtonStyle())
            }
          }
          .padding(.horizontal, 6)
          .padding(.vertical, 2)
          .background(Color.primary.opacity(0.06), in: Capsule())
        }
      }
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 10)
  }

  private func submitDraft() {
    let trimmed = composerText.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return }
    bridge.createCommentFromDraft(body: trimmed)
    composerText = ""
  }

  private func submitReply(nodeId: String) {
    let trimmed = composerText.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return }
    bridge.replyComment(nodeId: nodeId, body: trimmed)
    composerText = ""
  }
}
