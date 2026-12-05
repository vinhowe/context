import Foundation
import Observation
import UIKit

struct BoardArchiveNotice: Equatable, Sendable {
  let boardId: String
  let title: String
  let archived: Bool
  let switchedFromActive: Bool
}

/// Coordinates active board lifecycle, synchronous teardown/re-init, workspace metadata,
/// and WS `4004` / `404` deleted-board recovery across the iPad shell.
@MainActor
@Observable
final class BoardSessionController {
  private static let activeBoardDefaultsKey = "canvas_active_board_id"
  static let archiveActionId = "board.archive"
  static let unarchiveActionId = "board.unarchive"

  @ObservationIgnored let api: WorkspaceAPIClient
  @ObservationIgnored private var switchGen: Int = 0
  @ObservationIgnored private var recoveryTask: Task<Void, Never>?
  @ObservationIgnored private var archiveNoticeTask: Task<Void, Never>?
  @ObservationIgnored private var handlingDeletes: Set<String> = []
  @ObservationIgnored private var didBootstrap = false

  private(set) var bridge: CanvasEngineBridge?
  private(set) var boardEpoch: Int = 0
  var activeBoardId: String
  var boards: [BoardSummary] = []
  var folders: [FolderSummary] = []
  var isBoardSwitcherOpen = false
  var deletedNotice: String?
  var archiveNotice: BoardArchiveNotice?
  var emptyOfflineNotice: String?
  var isRecovering = false

  init(api: WorkspaceAPIClient = WorkspaceAPIClient(), autoStartSync: Bool = true) {
    self.api = api
    let saved = UserDefaults.standard.string(forKey: Self.activeBoardDefaultsKey)?
      .trimmingCharacters(in: .whitespacesAndNewlines)
    let rawId = (saved?.isEmpty == false ? saved! : "home")
    let initialId = DevStressPreset.isVirtualBoardId(rawId) ? "home" : rawId
    self.activeBoardId = initialId

    let initialBridge = CanvasEngineBridge(boardId: initialId, autoStartSync: autoStartSync)
    self.bridge = initialBridge
    initialBridge.onBoardDeleted = { [weak self] deletedId in
      self?.handleDeletedBoard(deletedId)
    }
  }

  var activeStressPreset: DevStressPreset? {
    DevStressPreset.from(boardId: activeBoardId)
  }

  var currentBoardTitle: String {
    if let stressTitle = DevStressPreset.title(forBoardId: activeBoardId) {
      return stressTitle
    }
    if let found = boards.first(where: { $0.id == activeBoardId }) {
      return found.title
    }
    return activeBoardId == "home" ? "Home" : activeBoardId
  }

  func openStressPreset(_ preset: DevStressPreset) {
    switchToBoard(preset.boardId)
  }

  var activeBoards: [BoardSummary] {
    boards.filter { !$0.archived }
  }

  var currentBoard: BoardSummary? {
    guard !DevStressPreset.isVirtualBoardId(activeBoardId) else { return nil }
    return boards.first(where: { $0.id == activeBoardId })
  }

  var isCurrentBoardArchived: Bool {
    currentBoard?.archived == true
  }

  func isBoardArchiveAction(_ id: String) -> Bool {
    id == Self.archiveActionId || id == Self.unarchiveActionId
  }

  func paletteBoardArchiveActions(query: String) -> [CanvasActionDescriptor] {
    guard let board = currentBoard else { return [] }
    let needle = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    let terms = board.archived
      ? [Self.unarchiveActionId, "unarchive board", "restore board", "boards"]
      : [Self.archiveActionId, "archive board", "boards"]
    if !needle.isEmpty && !terms.contains(where: { $0.contains(needle) }) {
      return []
    }
    return [
      CanvasActionDescriptor(
        id: board.archived ? Self.unarchiveActionId : Self.archiveActionId,
        copy_id: board.archived ? "boards.unarchive_current" : "boards.archive_current",
        fallback_title: board.archived ? "Unarchive board" : "Archive board",
        category: "Boards",
        enabled: true
      )
    ]
  }

  func dismissArchiveNotice() {
    archiveNoticeTask?.cancel()
    archiveNoticeTask = nil
    archiveNotice = nil
  }

  private func showArchiveNotice(_ notice: BoardArchiveNotice?) {
    archiveNoticeTask?.cancel()
    archiveNoticeTask = nil
    archiveNotice = notice
    guard notice != nil else { return }
    archiveNoticeTask = Task { [weak self] in
      try? await Task.sleep(for: .seconds(8))
      guard !Task.isCancelled else { return }
      self?.archiveNotice = nil
      self?.archiveNoticeTask = nil
    }
  }

  func toggleArchive(_ board: BoardSummary) async throws {
    let nextArchived = !board.archived
    _ = try await api.updateBoard(id: board.id, UpdateBoardRequest(archived: nextArchived))
    if nextArchived && board.id == activeBoardId {
      isBoardSwitcherOpen = false
      if let fallback = boards.first(where: { $0.id != board.id && !$0.archived }) {
        switchToBoard(fallback.id, preserveArchiveNotice: true)
        showArchiveNotice(
          BoardArchiveNotice(boardId: board.id, title: board.title, archived: true, switchedFromActive: true)
        )
        return
      }
      await refreshWorkspaceMetadata()
      dismissArchiveNotice()
      return
    }
    await refreshWorkspaceMetadata()
    showArchiveNotice(
      BoardArchiveNotice(boardId: board.id, title: board.title, archived: nextArchived, switchedFromActive: false)
    )
  }

  func toggleArchiveForCurrentBoard() async {
    guard let board = currentBoard else { return }
    try? await toggleArchive(board)
  }

  func undoArchiveNotice() async {
    guard let notice = archiveNotice else { return }
    dismissArchiveNotice()
    do {
      _ = try await api.updateBoard(id: notice.boardId, UpdateBoardRequest(archived: !notice.archived))
      if notice.switchedFromActive && notice.archived {
        switchToBoard(notice.boardId)
      } else {
        await refreshWorkspaceMetadata()
      }
    } catch {
      // Keep current workspace state if undo fails offline.
    }
  }

  func bootstrapWorkspace() async {
    guard !didBootstrap else { return }
    didBootstrap = true
    let bootGen = switchGen
    do {
      async let fetchedBoards = api.listBoards(includeArchived: true)
      async let fetchedFolders = api.listFolders()
      let (nextBoards, nextFolders) = try await (fetchedBoards, fetchedFolders)
      guard bootGen == switchGen else { return }
      self.boards = nextBoards
      self.folders = nextFolders
      if !DevStressPreset.isVirtualBoardId(activeBoardId),
        !nextBoards.contains(where: { $0.id == activeBoardId })
      {
        handleDeletedBoard(activeBoardId)
      }
    } catch {
      // Offline startup remains functional on local Rust/Metal state until server responds.
    }
  }

  func refreshWorkspaceMetadata() async {
    do {
      async let fetchedBoards = api.listBoards(includeArchived: true)
      async let fetchedFolders = api.listFolders()
      let (nextBoards, nextFolders) = try await (fetchedBoards, fetchedFolders)
      self.boards = nextBoards
      self.folders = nextFolders
    } catch {
      // Keep cached workspace metadata when server is unreachable.
    }
  }

  func teardownCurrentBoard(commitActiveEdit: Bool = true) {
    UIApplication.shared.sendAction(
      #selector(UIResponder.resignFirstResponder),
      to: nil,
      from: nil,
      for: nil
    )
    isBoardSwitcherOpen = false
    if let current = bridge {
      current.isPaletteOpen = false
      current.setEditingSection(nil)
      current.setEditingConnector(nil)
      if commitActiveEdit && current.editSession != nil {
        current.endEditing()
      }
      current.dispose()
    }
    bridge = nil
    boardEpoch &+= 1
  }

  func switchToBoard(_ targetId: String, deletedNoticeTitle: String? = nil, preserveArchiveNotice: Bool = false) {
    let stressPreset = DevStressPreset.from(boardId: targetId)
    if !preserveArchiveNotice {
      dismissArchiveNotice()
    }
    if stressPreset == nil && targetId == activeBoardId && bridge != nil && emptyOfflineNotice == nil && !isRecovering {
      isBoardSwitcherOpen = false
      if let deletedNoticeTitle {
        deletedNotice = deletedNoticeTitle
      }
      return
    }

    recoveryTask?.cancel()
    recoveryTask = nil
    isRecovering = false
    switchGen &+= 1
    let gen = switchGen

    activeBoardId = targetId
    if stressPreset == nil {
      UserDefaults.standard.set(targetId, forKey: Self.activeBoardDefaultsKey)
    }
    emptyOfflineNotice = nil
    deletedNotice = deletedNoticeTitle

    teardownCurrentBoard(commitActiveEdit: true)

    let nextBridge = CanvasEngineBridge(boardId: targetId, autoStartSync: stressPreset == nil)
    nextBridge.onBoardDeleted = { [weak self] deletedId in
      self?.handleDeletedBoard(deletedId)
    }
    self.bridge = nextBridge
    self.boardEpoch &+= 1

    if let stressPreset {
      Task { [weak nextBridge] in
        guard let nextBridge else { return }
        await DevStressBoard.hydrate(bridge: nextBridge, preset: stressPreset)
      }
      return
    }

    Task { [weak self] in
      guard let self, self.switchGen == gen else { return }
      await self.refreshWorkspaceMetadata()
    }
  }

  func handleDeletedBoard(_ deletedId: String) {
    guard deletedId == activeBoardId, !handlingDeletes.contains(deletedId) else { return }

    handlingDeletes.insert(deletedId)
    let startGen = switchGen
    recoveryTask?.cancel()
    isRecovering = true
    emptyOfflineNotice = nil
    teardownCurrentBoard(commitActiveEdit: false)

    recoveryTask = Task { [weak self] in
      guard let self else { return }
      defer {
        self.handlingDeletes.remove(deletedId)
        if self.switchGen == startGen {
          self.isRecovering = false
          self.recoveryTask = nil
        }
      }

      do {
        let activeList = try await self.api.listBoards(includeArchived: false)
        guard !Task.isCancelled, self.switchGen == startGen, self.activeBoardId == deletedId else {
          return
        }

        if let fallback = activeList.first(where: { $0.id != deletedId && !$0.archived }) {
          self.switchToBoard(fallback.id, deletedNoticeTitle: fallback.title)
          return
        }

        let created = try await self.api.createBoard(CreateBoardRequest(title: "Home"))
        guard !Task.isCancelled, self.switchGen == startGen, self.activeBoardId == deletedId else {
          return
        }
        self.switchToBoard(created.id, deletedNoticeTitle: created.title)
      } catch {
        guard !Task.isCancelled, self.switchGen == startGen, self.activeBoardId == deletedId else {
          return
        }
        self.teardownCurrentBoard(commitActiveEdit: false)
        self.emptyOfflineNotice = "Active board was deleted or is unavailable offline."
      }
    }
  }

  func retryBoardRecovery() async {
    recoveryTask?.cancel()
    switchGen &+= 1
    let startGen = switchGen
    emptyOfflineNotice = nil
    isRecovering = true

    let task = Task { [weak self] in
      guard let self else { return }
      defer {
        if self.switchGen == startGen {
          self.isRecovering = false
          self.recoveryTask = nil
        }
      }

      do {
        let activeList = try await self.api.listBoards(includeArchived: false)
        guard !Task.isCancelled, self.switchGen == startGen else { return }
        if let first = activeList.first(where: { !$0.archived }) {
          self.switchToBoard(first.id)
          return
        }
        let created = try await self.api.createBoard(CreateBoardRequest(title: "Home"))
        guard !Task.isCancelled, self.switchGen == startGen else { return }
        self.switchToBoard(created.id)
      } catch {
        guard !Task.isCancelled, self.switchGen == startGen else { return }
        self.emptyOfflineNotice = error.localizedDescription
      }
    }
    recoveryTask = task
    await task.value
  }

  @discardableResult
  func createAndSwitchBoard(
    title: String,
    parentFolderId: String? = nil,
    tags: [String] = []
  ) async throws -> BoardSummary {
    let created = try await api.createBoard(
      CreateBoardRequest(title: title, parent_folder_id: parentFolderId, tags: tags)
    )
    await refreshWorkspaceMetadata()
    switchToBoard(created.id)
    return created
  }
}
