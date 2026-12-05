import Foundation
import QuartzCore

extension CanvasEngineBridge {
  // MARK: - Authoritative Sync & Presence

  func setClientIdentity(clientId: String, displayName: String, clientKind: String = "ipad") {
    ffi?.callVoid(
      "set_client_identity",
      ["client_id": clientId, "display_name": displayName, "client_kind": clientKind]
    )
  }

  func syncConnected() {
    ffi?.callVoid("sync_connected")
  }

  func syncDisconnected() {
    lastPresencePos = nil
    lastPresenceTool = nil
    ffi?.callVoid("sync_disconnected")
  }

  func drainSyncOutbox() -> [String] {
    guard let ffi,
      let data = ffi.callRaw("drain_sync_outbox")?.data(using: .utf8),
      let array = try? JSONSerialization.jsonObject(with: data) as? [Any]
    else { return [] }
    return array.compactMap { item in
      guard let itemData = try? JSONSerialization.data(withJSONObject: item),
        let str = String(data: itemData, encoding: .utf8)
      else { return nil }
      return str
    }
  }

  func receiveSyncMsg(_ raw: String) -> Bool {
    guard let ffi else { return false }
    let changed = ffi.call("receive_sync_msg", ["msg_json": raw], as: Bool.self) ?? false
    if changed {
      afterSyncMutation(ffi: ffi)
      recordAgentTurnIfPresent(in: raw)
    }
    return changed
  }

  private struct AgentTurnWire: Decodable {
    let turn_id: String
    let op_count: Int
  }

  private func recordAgentTurnIfPresent(in raw: String) {
    guard raw.contains("\"agent_turn\""),
      let parsed = CanvasClientFFI.staticCall("extract_agent_turn", ["raw": raw], as: AgentTurnWire.self)
    else { return }
    let turnId = parsed.turn_id
    let opsLen = max(1, parsed.op_count)
    let nextCount = activeAgentTurn?.turnId == turnId ? (activeAgentTurn?.opCount ?? 0) + opsLen : opsLen
    activeAgentTurn = ActiveAgentTurnState(turnId: turnId, opCount: nextCount, undoing: false)
    agentTurnDismissTask?.cancel()
    agentTurnDismissTask = Task { [weak self] in
      try? await Task.sleep(for: .seconds(15))
      guard !Task.isCancelled else { return }
      self?.activeAgentTurn = nil
    }
  }

  func dismissAgentTurn() {
    agentTurnDismissTask?.cancel()
    agentTurnDismissTask = nil
    activeAgentTurn = nil
  }

  func undoActiveAgentTurn() {
    guard let current = activeAgentTurn, !current.undoing else { return }
    agentTurnDismissTask?.cancel()
    activeAgentTurn = ActiveAgentTurnState(turnId: current.turnId, opCount: current.opCount, undoing: true)
    let targetBoardId = boardId
    let turnId = current.turnId
    Task { [weak self] in
      do {
        _ = try await WorkspaceAPIClient().undoAgentTurn(boardId: targetBoardId, agentTurn: turnId)
        guard let self else { return }
        self.dismissAgentTurn()
        self.toastController.show(
          CanvasActionToast(
            copy_id: "toast.agent_turn_undone",
            variant: nil,
            fallback: "Undid agent changes",
            tone: .neutral
          )
        )
      } catch {
        guard let self, self.activeAgentTurn?.turnId == turnId else { return }
        self.activeAgentTurn = ActiveAgentTurnState(turnId: turnId, opCount: current.opCount, undoing: false)
      }
    }
  }

  /// Decode and apply a `CANV1` (`postcard` + `lz4_flex`) binary board snapshot.
  @discardableResult
  func receiveSnapshotBin(_ data: Data) -> Bool {
    guard let ffi, !data.isEmpty else { return false }
    let changed = ffi.receiveSnapshotBin(data)
    if changed {
      afterSyncMutation(ffi: ffi)
      refreshRemotePeers()
      onNeedsRedraw?()
    }
    return changed
  }

  /// Export the current synced authoritative board state as `CANV1` binary bytes for disk caching.
  func exportSnapshotBin() -> Data? {
    ffi?.exportSnapshotBin()
  }

  func lastSeenSeq() -> UInt64 {
    ffi?.lastSeenSeq() ?? 0
  }

  func afterSyncMutation(ffi: CanvasHandleFFI) {
    liveWidgetTileBridge.invalidateWidgetRefreshCache()
    if activeWidget != nil, let json = ffi.callRaw("active_widget_session"), let data = json.data(using: .utf8) {
      do {
        let decoded = try JSONDecoder().decode(CanvasRenderedWidget?.self, from: data)
        if decoded != activeWidget {
          activeWidget = decoded
          if decoded == nil {
            widgetSandboxResetToken &+= 1
            isCapturingWidgetSnapshot = false
          }
        }
      } catch {}
    }
    if editSession != nil {
      refreshEditSession()
    }
    refreshSemanticTree()
    scheduleOcrIfNeeded()
  }

  func refreshRemotePeers() {
    guard let ffi else {
      remotePeers = []
      return
    }
    remotePeers = ffi.call("remote_peers_screen", as: [ScreenPeerPresence].self) ?? []
  }

  func flushSyncOutbox() {
    syncClient?.flushOutbox()
  }

  func emitPresence(x: Double, y: Double, visible: Bool, force: Bool = false) {
    guard let ffi else { return }
    let now = CACurrentMediaTime()
    if visible {
      let toolChanged = lastPresenceTool != toolMode
      if !force && !toolChanged {
        if now - lastPresenceSendTime < Self.presenceThrottleSec { return }
        if let prev = lastPresencePos, hypot(x - prev.x, y - prev.y) < Self.presenceDeadbandPt {
          return
        }
      }
      lastPresencePos = CGPoint(x: x, y: y)
      lastPresenceTool = toolMode
    } else {
      if !force && lastPresencePos == nil { return }
      lastPresencePos = nil
      lastPresenceTool = nil
    }
    lastPresenceSendTime = now
    ffi.queuePresence(screenX: x, screenY: y, visible: visible)
    flushSyncOutbox()
  }

  func resetPresenceStepClock() {
    lastPresenceStepTime = CACurrentMediaTime()
  }

  func clearPresence(force: Bool = false) {
    emitPresence(x: 0, y: 0, visible: false, force: force)
  }

  func reemitPresenceForToolChange() {
    guard let pos = lastPresencePos, lastPresenceTool != toolMode else { return }
    emitPresence(x: pos.x, y: pos.y, visible: true, force: true)
  }


  // MARK: - Background Chunked Vision OCR

  func pendingOcrCount() -> Int {
    ffi?.call("pending_ocr_count", as: Int.self) ?? 0
  }

  func pendingOcrStrokes(limit: Int = 32) -> [CanvasPendingOcrStroke] {
    ffi?.call("pending_ocr_strokes_limited", ["max_strokes": max(0, limit)], as: [CanvasPendingOcrStroke].self) ?? []
  }

  @discardableResult
  func applyInkOcr(_ payload: CanvasInkOcrPayload) -> Bool {
    guard let ffi,
      let data = try? JSONEncoder().encode(payload),
      let json = String(data: data, encoding: .utf8)
    else { return false }
    return ffi.call("apply_ink_ocr", ["payload_json": json], as: Bool.self) ?? false
  }

  @discardableResult
  func applyInkOcrBatch(_ payloads: [CanvasInkOcrPayload]) -> Int {
    guard !payloads.isEmpty,
      let ffi,
      let data = try? JSONEncoder().encode(payloads),
      let json = String(data: data, encoding: .utf8)
    else { return 0 }
    return ffi.call("apply_ink_ocr_batch", ["payload_json": json], as: Int.self) ?? 0
  }

  /// Schedule bounded background Vision OCR in small chunks (<=32 strokes per atomic patch).
  /// Never re-serializes pending strokes while a chunk is already in flight, eliminating
  /// main-thread JSON storms on large imported handwriting boards.
  func scheduleOcrIfNeeded(initialDelayMs: Int = 750) {
    guard !isDisposed else { return }
    if ocrTask != nil {
      return
    }
    guard pendingOcrCount() > 0 else {
      return
    }
    ocrTask = Task(priority: .utility) { [weak self] in
      try? await Task.sleep(for: .milliseconds(initialDelayMs))
      guard !Task.isCancelled, let self, !self.isDisposed else { return }
      let chunk = self.pendingOcrStrokes(limit: 32)
      guard !chunk.isEmpty else {
        self.ocrTask = nil
        return
      }
      let results = await self.ocrService.recognize(strokes: chunk)
      guard !Task.isCancelled, !self.isDisposed else { return }
      let appliedCount = self.applyInkOcrBatch(results)
      self.ocrTask = nil
      if appliedCount > 0 {
        self.refreshSemanticTree()
        self.flushSyncOutbox()
        self.onNeedsRedraw?()
      }
      if !Task.isCancelled, !self.isDisposed, self.pendingOcrCount() > 0 {
        self.scheduleOcrIfNeeded(initialDelayMs: 350)
      }
    }
  }

}
