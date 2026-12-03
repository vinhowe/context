import Foundation
import QuartzCore

extension CanvasEngineBridge {
  // MARK: - Authoritative Sync & Presence

  func setClientIdentity(clientId: String, displayName: String, clientKind: String = "ipad") {
    guard let h = handle else { return }
    clientId.withCString { cid in
      displayName.withCString { name in
        clientKind.withCString { kind in
          canvas_set_client_identity(h, cid, name, kind)
        }
      }
    }
  }

  func syncConnected() {
    if let h = handle { canvas_sync_connected(h) }
  }

  func syncDisconnected() {
    lastPresencePos = nil
    lastPresenceTool = nil
    if let h = handle { canvas_sync_disconnected(h) }
  }

  func drainSyncOutbox() -> [String] {
    guard let h = handle, let ptr = canvas_drain_sync_outbox_json(h) else { return [] }
    defer { canvas_free_string(ptr) }
    let json = String(cString: ptr)
    guard let data = json.data(using: .utf8),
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
    guard let h = handle else { return false }
    let changed = raw.withCString { canvas_receive_sync_msg_json(h, $0) }
    if changed {
      afterSyncMutation(handle: h)
      recordAgentTurnIfPresent(in: raw)
    }
    return changed
  }

  private func recordAgentTurnIfPresent(in raw: String) {
    guard raw.contains("\"agent_turn\""),
      let data = raw.data(using: .utf8),
      let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
      let msgType = obj["type"] as? String,
      msgType == "committed" || msgType == "text_update",
      let turnId = obj["agent_turn"] as? String,
      !turnId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    else { return }
    let opsLen = max(1, (obj["ops"] as? [Any])?.count ?? 1)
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
    guard !isDisposed, let h = handle, !data.isEmpty else { return false }
    let changed = data.withUnsafeBytes { raw -> Bool in
      guard let base = raw.bindMemory(to: UInt8.self).baseAddress else { return false }
      return canvas_receive_snapshot_bin(h, base, raw.count)
    }
    if changed {
      afterSyncMutation(handle: h)
      refreshRemotePeers()
      onNeedsRedraw?()
    }
    return changed
  }

  /// Export the current synced authoritative board state as `CANV1` binary bytes for disk caching.
  func exportSnapshotBin() -> Data? {
    guard !isDisposed, let h = handle else { return nil }
    var outLen: Int = 0
    guard let ptr = canvas_export_snapshot_bin(h, &outLen), outLen > 0 else { return nil }
    defer { canvas_free_bytes(ptr, outLen) }
    return Data(bytes: ptr, count: outLen)
  }

  func lastSeenSeq() -> UInt64 {
    guard !isDisposed, let h = handle else { return 0 }
    return canvas_last_seen_seq(h)
  }

  func afterSyncMutation(handle h: OpaquePointer) {
    liveWidgetTileBridge.invalidateWidgetRefreshCache()
    if activeWidget != nil, let sPtr = canvas_active_widget_session_json(h) {
      defer { canvas_free_string(sPtr) }
      let json = String(cString: sPtr)
      if let data = json.data(using: .utf8) {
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
    }
    if editSession != nil {
      refreshEditSession()
    }
    refreshSemanticTree()
    scheduleOcrIfNeeded()
  }

  func refreshRemotePeers() {
    guard let h = handle, let ptr = canvas_remote_peers_screen_json(h) else {
      remotePeers = []
      return
    }
    defer { canvas_free_string(ptr) }
    let json = String(cString: ptr)
    guard let data = json.data(using: .utf8) else { return }
    remotePeers = (try? JSONDecoder().decode([ScreenPeerPresence].self, from: data)) ?? []
  }

  func flushSyncOutbox() {
    syncClient?.flushOutbox()
  }

  func emitPresence(x: Double, y: Double, visible: Bool, force: Bool = false) {
    guard let h = handle else { return }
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
    canvas_queue_presence(h, x, y, visible)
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
    guard !isDisposed, let h = handle else { return 0 }
    return Int(canvas_pending_ocr_count(h))
  }

  func pendingOcrStrokes(limit: Int = 32) -> [CanvasPendingOcrStroke] {
    guard !isDisposed, let h = handle,
      let ptr = canvas_pending_ocr_strokes_limited_json(h, max(0, limit))
    else {
      return []
    }
    defer { canvas_free_string(ptr) }
    let json = String(cString: ptr)
    guard let data = json.data(using: .utf8) else { return [] }
    return (try? JSONDecoder().decode([CanvasPendingOcrStroke].self, from: data)) ?? []
  }

  @discardableResult
  func applyInkOcr(_ payload: CanvasInkOcrPayload) -> Bool {
    guard !isDisposed,
      let h = handle,
      let data = try? JSONEncoder().encode(payload),
      let json = String(data: data, encoding: .utf8)
    else { return false }
    return json.withCString { canvas_apply_ink_ocr_json(h, $0) }
  }

  @discardableResult
  func applyInkOcrBatch(_ payloads: [CanvasInkOcrPayload]) -> Int {
    guard !isDisposed,
      !payloads.isEmpty,
      let h = handle,
      let data = try? JSONEncoder().encode(payloads),
      let json = String(data: data, encoding: .utf8)
    else { return 0 }
    return Int(json.withCString { canvas_apply_ink_ocr_batch_json(h, $0) })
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
