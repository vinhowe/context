import Foundation
import Observation
import UIKit

/// Coordinates active board lifecycle, synchronous teardown/re-init, workspace metadata,
/// and WS `4004` / `404` deleted-board recovery across the iPad shell.
@MainActor
@Observable
final class BoardSessionController {
  private static let activeBoardDefaultsKey = "canvas_active_board_id"

  @ObservationIgnored let api: WorkspaceAPIClient
  @ObservationIgnored private var switchGen: Int = 0
  @ObservationIgnored private var recoveryTask: Task<Void, Never>?
  @ObservationIgnored private var handlingDeletes: Set<String> = []
  @ObservationIgnored private var didBootstrap = false

  private(set) var bridge: CanvasEngineBridge?
  private(set) var boardEpoch: Int = 0
  var activeBoardId: String
  var boards: [BoardSummary] = []
  var folders: [FolderSummary] = []
  var isBoardSwitcherOpen = false
  var deletedNotice: String?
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

  func switchToBoard(_ targetId: String, deletedNoticeTitle: String? = nil) {
    let stressPreset = DevStressPreset.from(boardId: targetId)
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
