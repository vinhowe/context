import SwiftUI

/// Top status banners for deleted-board recovery, archived-board state, archive Undo, and media errors.
struct BoardStatusBannersView: View {
  let session: BoardSessionController
  let mediaImport: MediaImportCoordinator?

  private var showArchiveNotice: Bool {
    guard let notice = session.archiveNotice else { return false }
    return !(session.isCurrentBoardArchived && notice.boardId == session.activeBoardId)
  }

  var body: some View {
    VStack(spacing: 8) {
      if let noticeTitle = session.deletedNotice {
        HStack(spacing: 8) {
          ContextIcon(.info, size: 15)
            .foregroundStyle(.secondary)
          CopyText(
            id: "boards.deleted_notice",
            fallback: "Active board was deleted. Switched to {title}.",
            params: ["title": noticeTitle],
            textStyle: .subheadline
          )
          .lineLimit(2)
          Button {
            session.deletedNotice = nil
          } label: {
            ContextIcon(.x, size: 12, strokeWidth: 2.25)
              .foregroundStyle(.secondary)
              .frame(width: 24, height: 24)
              .contentShape(Rectangle())
          }
          .buttonStyle(NativeTapButtonStyle())
          .accessibilityLabel("Dismiss notice")
          .accessibilityIdentifier("chrome-deleted-notice-dismiss")
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .surfacePod(cornerRadius: DesignTokens.radiusPod)
        .padding(.horizontal, 16)
      }

      if session.isCurrentBoardArchived {
        HStack(spacing: 10) {
          ContextIcon(.archive, size: 15)
            .foregroundStyle(.secondary)
          CopyText(
            id: "boards.viewing_archived_notice",
            fallback: "This board is archived",
            textStyle: .subheadline
          )
          .lineLimit(1)
          Button {
            Task { await session.toggleArchiveForCurrentBoard() }
          } label: {
            HStack(spacing: 5) {
              ContextIcon(.archiveRestore, size: 13)
              CopyText(id: "boards.restore_action", fallback: "Restore", textStyle: .footnote)
                .fontWeight(.medium)
            }
            .padding(.horizontal, 9)
            .frame(height: 26)
            .background(
              Color.primary.opacity(0.08),
              in: RoundedRectangle(cornerRadius: 6, style: .continuous)
            )
          }
          .buttonStyle(NativeTapButtonStyle())
          .accessibilityIdentifier("chrome-archived-restore")
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 7)
        .surfacePod(cornerRadius: DesignTokens.radiusPod)
        .padding(.horizontal, 16)
      }

      if showArchiveNotice, let notice = session.archiveNotice {
        HStack(spacing: 10) {
          ContextIcon(notice.archived ? .archive : .archiveRestore, size: 15)
            .foregroundStyle(.secondary)
          CopyText(
            id: notice.archived ? "boards.archived_notice" : "boards.unarchived_notice",
            fallback: notice.archived ? "Archived “{title}”" : "Restored “{title}”",
            params: ["title": notice.title],
            textStyle: .subheadline
          )
          .lineLimit(1)
          if notice.archived {
            Button {
              Task { await session.undoArchiveNotice() }
            } label: {
              HStack(spacing: 5) {
                ContextIcon(.undo, size: 13)
                CopyText(id: "boards.undo_action", fallback: "Undo", textStyle: .footnote)
                  .fontWeight(.medium)
              }
              .padding(.horizontal, 9)
              .frame(height: 26)
              .background(
                Color.primary.opacity(0.08),
                in: RoundedRectangle(cornerRadius: 6, style: .continuous)
              )
            }
            .buttonStyle(NativeTapButtonStyle())
            .accessibilityIdentifier("chrome-archive-undo")
          }
          Button {
            session.dismissArchiveNotice()
          } label: {
            ContextIcon(.x, size: 12, strokeWidth: 2.25)
              .foregroundStyle(.secondary)
              .frame(width: 24, height: 24)
              .contentShape(Rectangle())
          }
          .buttonStyle(NativeTapButtonStyle())
          .accessibilityLabel("Dismiss notice")
          .accessibilityIdentifier("chrome-archive-notice-dismiss")
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 7)
        .surfacePod(cornerRadius: DesignTokens.radiusPod)
        .padding(.horizontal, 16)
      }

      if let errorMsg = mediaImport?.importErrorMessage {
        HStack(spacing: 8) {
          ContextIcon(.alertTriangle, size: 15)
            .foregroundStyle(.orange)
          Text(errorMsg)
            .font(.subheadline)
            .lineLimit(2)
          Button {
            mediaImport?.dismissError()
          } label: {
            ContextIcon(.x, size: 12, strokeWidth: 2.25)
              .foregroundStyle(.secondary)
              .frame(width: 24, height: 24)
              .contentShape(Rectangle())
          }
          .buttonStyle(NativeTapButtonStyle())
          .accessibilityLabel("Dismiss import error")
          .accessibilityIdentifier("chrome-import-error-dismiss")
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .surfacePod(cornerRadius: DesignTokens.radiusPod, borderOverride: Color.orange.opacity(0.35))
        .padding(.horizontal, 16)
      }
    }
  }
}
