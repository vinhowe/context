import Foundation
import Network
import XCTest
@testable import CanvasIPad

private enum LoopbackServerBehavior: Sendable {
  case sendSnapshotAndHold(Data)
  case closeImmediately
  case closeWithPrivateCode(UInt16)
  case dropFirstNThenSendSnapshotAndCloseAfter(drops: Int, snapshot: Data, holdMs: UInt64)
}

/// Real in-process RFC 6455 loopback WebSocket server backed by `Network.NWListener`
/// so tests exercise Apple's actual `URLSessionWebSocketTask` framing & size limits.
private final class LoopbackWebSocketServer: @unchecked Sendable {
  private let queue = DispatchQueue(label: "dev.vin.canvas.tests.loopback-ws")
  private let lock = NSLock()
  private let behavior: LoopbackServerBehavior
  private var listener: NWListener?
  private var activeConnections: [NWConnection] = []
  private var _connectionCount: Int = 0
  private var _receivedClientMessages: [String] = []

  var connectionCount: Int {
    lock.lock()
    defer { lock.unlock() }
    return _connectionCount
  }

  var receivedClientMessages: [String] {
    lock.lock()
    defer { lock.unlock() }
    return _receivedClientMessages
  }

  init(behavior: LoopbackServerBehavior) {
    self.behavior = behavior
  }

  func start() async throws -> UInt16 {
    let wsOptions = NWProtocolWebSocket.Options()
    wsOptions.autoReplyPing = true
    wsOptions.maximumMessageSize = 16 * 1024 * 1024

    let params = NWParameters.tcp
    params.allowLocalEndpointReuse = true
    params.defaultProtocolStack.applicationProtocols.insert(wsOptions, at: 0)

    let listener = try NWListener(using: params, on: .any)
    self.listener = listener

    listener.newConnectionHandler = { [weak self] conn in
      self?.handleConnection(conn)
    }

    return try await withCheckedThrowingContinuation { continuation in
      let resumed = LockedFlag()
      listener.stateUpdateHandler = { state in
        switch state {
        case .ready:
          guard resumed.trySet() else { return }
          if let port = listener.port?.rawValue {
            continuation.resume(returning: port)
          } else {
            continuation.resume(
              throwing: NSError(
                domain: "LoopbackWebSocketServer",
                code: 1,
                userInfo: [NSLocalizedDescriptionKey: "NWListener ready without port"]
              )
            )
          }
        case .failed(let error):
          guard resumed.trySet() else { return }
          continuation.resume(throwing: error)
        default:
          break
        }
      }
      listener.start(queue: queue)
    }
  }

  func stop() {
    lock.lock()
    let conns = activeConnections
    activeConnections.removeAll()
    lock.unlock()
    for conn in conns {
      conn.cancel()
    }
    listener?.cancel()
    listener = nil
  }

  private func handleConnection(_ conn: NWConnection) {
    lock.lock()
    _connectionCount += 1
    let attemptIndex = _connectionCount
    activeConnections.append(conn)
    lock.unlock()

    conn.start(queue: queue)
    receiveNext(on: conn, attemptIndex: attemptIndex, handledFirstMessage: false)
  }

  private func receiveNext(
    on conn: NWConnection,
    attemptIndex: Int,
    handledFirstMessage: Bool
  ) {
    conn.receiveMessage { [weak self] data, context, _, error in
      guard let self else { return }
      if error != nil {
        conn.cancel()
        return
      }
      if let data,
        let meta = context?.protocolMetadata(definition: NWProtocolWebSocket.definition)
          as? NWProtocolWebSocket.Metadata,
        meta.opcode == .text,
        let text = String(data: data, encoding: .utf8)
      {
        self.lock.lock()
        self._receivedClientMessages.append(text)
        self.lock.unlock()

        if !handledFirstMessage {
          self.respondOnHello(conn: conn, attemptIndex: attemptIndex)
        }
      }
      self.receiveNext(on: conn, attemptIndex: attemptIndex, handledFirstMessage: true)
    }
  }

  private func respondOnHello(conn: NWConnection, attemptIndex: Int) {
    switch behavior {
    case .sendSnapshotAndHold(let payload):
      sendText(payload, on: conn)
    case .closeImmediately:
      sendClose(code: .protocolCode(.normalClosure), on: conn)
    case .closeWithPrivateCode(let code):
      sendClose(code: .privateCode(code), on: conn)
    case .dropFirstNThenSendSnapshotAndCloseAfter(let drops, let payload, let holdMs):
      if attemptIndex <= drops {
        sendClose(code: .protocolCode(.normalClosure), on: conn)
      } else {
        sendText(payload, on: conn) {
          self.queue.asyncAfter(deadline: .now() + .milliseconds(Int(holdMs))) {
            self.sendClose(code: .protocolCode(.normalClosure), on: conn)
          }
        }
      }
    }
  }

  private func sendText(_ data: Data, on conn: NWConnection, after: (@Sendable () -> Void)? = nil) {
    let meta = NWProtocolWebSocket.Metadata(opcode: .text)
    let ctx = NWConnection.ContentContext(identifier: "ws-text", metadata: [meta])
    conn.send(
      content: data,
      contentContext: ctx,
      isComplete: true,
      completion: .contentProcessed { _ in
        after?()
      }
    )
  }

  private func sendClose(code: NWProtocolWebSocket.CloseCode, on conn: NWConnection) {
    let meta = NWProtocolWebSocket.Metadata(opcode: .close)
    meta.closeCode = code
    let ctx = NWConnection.ContentContext(identifier: "ws-close", metadata: [meta])
    conn.send(
      content: Data(),
      contentContext: ctx,
      isComplete: true,
      completion: .contentProcessed { _ in
        conn.cancel()
      }
    )
  }
}

private final class LockedFlag: @unchecked Sendable {
  private let lock = NSLock()
  private var set = false

  func trySet() -> Bool {
    lock.lock()
    defer { lock.unlock() }
    if set { return false }
    set = true
    return true
  }
}

/// Build a valid Rust `SyncServerMsg::Snapshot` JSON containing `strokeCount` ink strokes
/// with `pointsPerStroke` samples each (matching real GoodNotes-imported handwriting scale).
private func makeInkSnapshotPayload(
  boardId: String,
  serverSeq: Int = 24,
  strokeCount: Int,
  pointsPerStroke: Int
) -> Data {
  let pointChunk = Array(
    repeating: #"{"dx":2.25,"dy":0.75,"dt_ms":4,"pressure":0.55,"tilt_x":0.1,"tilt_y":0.05}"#,
    count: pointsPerStroke
  ).joined(separator: ",")

  var nodes: [String] = []
  nodes.reserveCapacity(strokeCount)
  for i in 0..<strokeCount {
    let x = (i % 20) * 120
    let y = (i / 20) * 60
    let z = String(format: "a%05d", i)
    let nodeJson = """
      {"id":"stroke-\(i)","parent":null,"bounds":{"x":\(x),"y":\(y),"width":110,"height":40},"rotation_rad":0,"z_order":"\(z)","kind":{"type":"ink","origin":{"x":\(x),"y":\(y)},"created_at_ms":1700000000000,"color":{"l":0.25,"c":0.02,"h":240,"a":1.0},"base_width":2.5,"points":[\(pointChunk)]}}
      """
    nodes.append(nodeJson)
  }
  let snapshot = """
    {"type":"snapshot","board_id":"\(boardId)","server_seq":\(serverSeq),"nodes":[\(nodes.joined(separator: ","))],"acked_ops":[]}
    """
  return Data(snapshot.utf8)
}

@MainActor
final class CanvasSyncClientTests: XCTestCase {
  private func waitUntil(
    timeoutSec: TimeInterval = 5.0,
    pollMs: UInt64 = 15,
    onTick: (() -> Void)? = nil,
    condition: () -> Bool
  ) async -> Bool {
    let deadline = Date().addingTimeInterval(timeoutSec)
    while Date() < deadline {
      onTick?()
      if condition() {
        return true
      }
      try? await Task.sleep(for: .milliseconds(Int(pollMs)))
    }
    onTick?()
    return condition()
  }

  /// Regression test for `"Self context"` (`goodnotes-import`, 3.48 MB snapshot):
  /// Apple's default `URLSessionWebSocketTask.maximumMessageSize` is 1 MB, which threw
  /// `EMSGSIZE` on every connect and looped Ready <-> Queueing forever.
  func testLargeSnapshotExceeding1MBHydratesAndStaysOnline() async throws {
    let boardId = "brd_large_snapshot"
    let payload = makeInkSnapshotPayload(boardId: boardId, strokeCount: 600, pointsPerStroke: 48)
    XCTAssertGreaterThan(
      payload.count,
      2 * 1024 * 1024,
      "Fixture must exceed iOS 1 MB default URLSessionWebSocketTask.maximumMessageSize"
    )

    let server = LoopbackWebSocketServer(behavior: .sendSnapshotAndHold(payload))
    let port = try await server.start()
    defer { server.stop() }

    let bridge = CanvasEngineBridge(boardId: boardId, autoStartSync: false)
    let client = CanvasSyncClient(
      bridge: bridge,
      serverBaseURL: "ws://127.0.0.1:\(port)",
      snapshotCache: nil,
      enableHttpSnapshotHydration: false,
      initialBackoffSec: 0.05,
      maxBackoffSec: 0.4
    )
    defer { client.stop() }

    XCTAssertEqual(bridge.syncStatus, .offline)
    client.start()

    let hydrated = await waitUntil(timeoutSec: 6.0) {
      bridge.syncStatus == .online
    }
    XCTAssertTrue(hydrated, "Client must hydrate >2 MB snapshot and transition to .online")

    // Hold steady for 250ms and verify zero reconnect churn or status oscillation.
    var sawOfflineAfterOnline = false
    for _ in 0..<10 {
      try? await Task.sleep(for: .milliseconds(25))
      if bridge.syncStatus != .online {
        sawOfflineAfterOnline = true
      }
    }
    XCTAssertFalse(sawOfflineAfterOnline, "Large board must stay steadily .online after hydration")
    XCTAssertEqual(client.connectAttemptCount, 1)
    XCTAssertEqual(client.reconnectCount, 0)
    XCTAssertEqual(server.connectionCount, 1)

    let snap = bridge.prepareFrameSnapshot(viewportW: 1024, viewportH: 768, dpr: 2.0, isDark: false)
    XCTAssertEqual(snap.nodeCount, 600, "All 600 ink strokes from >2 MB snapshot must hydrate into Rust")
  }

  /// Deterministically reproduces the `EMSGSIZE` failure mode with a 4 KB cap vs a ~16 KB snapshot:
  /// verifies zero premature `.online` flashes and strict exponential backoff progression.
  func testOversizedFrameExceedingConfiguredCapDoesNotFlashOnlineOrSpin() async throws {
    let boardId = "brd_oversized_cap"
    let payload = makeInkSnapshotPayload(boardId: boardId, strokeCount: 8, pointsPerStroke: 25)
    XCTAssertGreaterThan(payload.count, 10_000)

    let server = LoopbackWebSocketServer(behavior: .sendSnapshotAndHold(payload))
    let port = try await server.start()
    defer { server.stop() }

    let bridge = CanvasEngineBridge(boardId: boardId, autoStartSync: false)
    let client = CanvasSyncClient(
      bridge: bridge,
      serverBaseURL: "ws://127.0.0.1:\(port)",
      snapshotCache: nil,
      enableHttpSnapshotHydration: false,
      maximumMessageSize: 4096,
      initialBackoffSec: 0.05,
      maxBackoffSec: 0.4
    )
    defer { client.stop() }

    var everFlashedOnline = false
    client.start()

    let backedOff = await waitUntil(
      timeoutSec: 5.0,
      pollMs: 10,
      onTick: {
        if bridge.syncStatus == .online {
          everFlashedOnline = true
        }
      },
      condition: {
        client.scheduledBackoffsSec.count >= 3
      }
    )

    XCTAssertTrue(backedOff, "Client must retry with recorded backoff schedule")
    XCTAssertFalse(everFlashedOnline, "Must never flash .online when initial snapshot exceeds frame cap")
    XCTAssertEqual(bridge.syncStatus, .offline)
    XCTAssertEqual(
      Array(client.scheduledBackoffsSec.prefix(3)),
      [0.05, 0.10, 0.20],
      "Backoff must strictly double (0.05 -> 0.10 -> 0.20) instead of resetting on connect()"
    )
  }

  /// When a server accepts WS upgrade and immediately closes before sending a valid sync frame,
  /// the green dot must never strobe `.online` and backoff must grow monotonically.
  func testConnectThenImmediateDropNeverFlashesOnlineAndBacksOff() async throws {
    let boardId = "brd_immediate_drop"
    let server = LoopbackWebSocketServer(behavior: .closeImmediately)
    let port = try await server.start()
    defer { server.stop() }

    let bridge = CanvasEngineBridge(boardId: boardId, autoStartSync: false)
    let client = CanvasSyncClient(
      bridge: bridge,
      serverBaseURL: "ws://127.0.0.1:\(port)",
      snapshotCache: nil,
      enableHttpSnapshotHydration: false,
      initialBackoffSec: 0.05,
      maxBackoffSec: 0.4
    )
    defer { client.stop() }

    var everFlashedOnline = false
    client.start()

    let backedOff = await waitUntil(
      timeoutSec: 5.0,
      pollMs: 10,
      onTick: {
        if bridge.syncStatus == .online {
          everFlashedOnline = true
        }
      },
      condition: {
        client.scheduledBackoffsSec.count >= 3
      }
    )

    XCTAssertTrue(backedOff)
    XCTAssertFalse(everFlashedOnline, "Immediate close after handshake must never flash .online")
    XCTAssertEqual(Array(client.scheduledBackoffsSec.prefix(3)), [0.05, 0.10, 0.20])
  }

  /// Once a connection recovers and receives a valid snapshot, backoff must reset to initial delay
  /// so a later mid-session disconnect reconnects promptly.
  func testHealthySessionResetsBackoffAfterRecovery() async throws {
    let boardId = "brd_recover_backoff"
    let payload = makeInkSnapshotPayload(boardId: boardId, strokeCount: 2, pointsPerStroke: 4)
    let server = LoopbackWebSocketServer(
      behavior: .dropFirstNThenSendSnapshotAndCloseAfter(drops: 2, snapshot: payload, holdMs: 80)
    )
    let port = try await server.start()
    defer { server.stop() }

    let bridge = CanvasEngineBridge(boardId: boardId, autoStartSync: false)
    let client = CanvasSyncClient(
      bridge: bridge,
      serverBaseURL: "ws://127.0.0.1:\(port)",
      snapshotCache: nil,
      enableHttpSnapshotHydration: false,
      initialBackoffSec: 0.05,
      maxBackoffSec: 0.4
    )
    defer { client.stop() }

    var sawOnline = false
    client.start()

    let done = await waitUntil(
      timeoutSec: 5.0,
      pollMs: 10,
      onTick: {
        if bridge.syncStatus == .online {
          sawOnline = true
        }
      },
      condition: {
        client.scheduledBackoffsSec.count >= 3
      }
    )

    XCTAssertTrue(done)
    XCTAssertTrue(sawOnline, "Attempt #3 should hydrate and reach .online")
    XCTAssertEqual(
      Array(client.scheduledBackoffsSec.prefix(3)),
      [0.05, 0.10, 0.05],
      "First 2 failures double (0.05 -> 0.10); after healthy attempt #3 drops, backoff resets to 0.05"
    )
  }

  /// WS close code 4004 (`board deleted`) must invoke `onBoardDeleted` once and stop reconnecting.
  func testBoardDeleted4004StopsReconnecting() async throws {
    let boardId = "brd_deleted_4004"
    let server = LoopbackWebSocketServer(behavior: .closeWithPrivateCode(4004))
    let port = try await server.start()
    defer { server.stop() }

    let bridge = CanvasEngineBridge(boardId: boardId, autoStartSync: false)
    var deletedIds: [String] = []
    let client = CanvasSyncClient(
      bridge: bridge,
      serverBaseURL: "ws://127.0.0.1:\(port)",
      snapshotCache: nil,
      enableHttpSnapshotHydration: false,
      initialBackoffSec: 0.05,
      maxBackoffSec: 0.4,
      onBoardDeleted: { deletedIds.append($0) }
    )
    defer { client.stop() }

    client.start()

    let notified = await waitUntil(timeoutSec: 5.0) { !deletedIds.isEmpty }
    XCTAssertTrue(notified, "Close code 4004 must fire onBoardDeleted")
    XCTAssertEqual(deletedIds, [boardId])

    try? await Task.sleep(for: .milliseconds(150))
    XCTAssertEqual(bridge.syncStatus, .offline)
    XCTAssertEqual(client.terminalReason, .deleted)
    XCTAssertEqual(client.reconnectCount, 0, "Deleted board must never schedule reconnects")
    XCTAssertEqual(server.connectionCount, 1)
    client.start()
    try? await Task.sleep(for: .milliseconds(80))
    XCTAssertEqual(server.connectionCount, 1, "Terminal deleted state must block subsequent start()")
  }

  /// Production hydration contract:
  /// 1. First cold open fetches compact `CANV1` binary snapshot over HTTP (`>5x` smaller than JSON),
  ///    hydrates all 600 ink strokes into Rust, and persists to `BoardSnapshotCache`.
  /// 2. Second cold open hydrates instantaneously from `BoardSnapshotCache`, sends `If-None-Match: "seq-24"`,
  ///    receives `304 Not Modified` (0 bytes downloaded), and keeps `lastSeenSeq == 24`.
  func testHttpCanv1HydrationAndDiskCacheWith304NotModified() async throws {
    let boardId = "brd_http_canv1"
    let jsonPayload = makeInkSnapshotPayload(boardId: boardId, serverSeq: 24, strokeCount: 600, pointsPerStroke: 48)
    let seedBridge = CanvasEngineBridge(boardId: boardId, autoStartSync: false)
    XCTAssertTrue(seedBridge.receiveSyncMsg(String(decoding: jsonPayload, as: UTF8.self)))
    let canv1Bytes = try XCTUnwrap(seedBridge.exportSnapshotBin())
    XCTAssertGreaterThan(jsonPayload.count, 2 * 1024 * 1024)
    XCTAssertLessThan(
      canv1Bytes.count * 5,
      jsonPayload.count,
      "CANV1 binary snapshot must be >=5x smaller than JSON"
    )

    let httpServer = LoopbackHttpSnapshotServer(canv1Bytes: canv1Bytes, etag: "\"seq-24\"", serverSeq: 24)
    let port = try await httpServer.start()
    defer { httpServer.stop() }

    let tmpDir = FileManager.default.temporaryDirectory
      .appendingPathComponent("canvas-snap-cache-\(UUID().uuidString)", isDirectory: true)
    defer { try? FileManager.default.removeItem(at: tmpDir) }
    let cache = BoardSnapshotCache(directoryURL: tmpDir)

    // Cold open #1: fetches CANV1 over HTTP and writes to disk cache.
    let bridge1 = CanvasEngineBridge(boardId: boardId, autoStartSync: false)
    let client1 = CanvasSyncClient(
      bridge: bridge1,
      serverBaseURL: "http://127.0.0.1:\(port)",
      snapshotCache: cache,
      enableHttpSnapshotHydration: true,
      initialBackoffSec: 5.0,
      maxBackoffSec: 8.0
    )
    client1.start()
    let fetched1 = await waitUntil(timeoutSec: 5.0) {
      client1.httpSnapshotFetchCount == 1
    }
    XCTAssertTrue(fetched1, "First open must hydrate from HTTP CANV1 snapshot")
    XCTAssertEqual(bridge1.lastSeenSeq(), 24)
    let snap1 = bridge1.prepareFrameSnapshot(viewportW: 1024, viewportH: 768, dpr: 2.0, isDark: false)
    XCTAssertEqual(snap1.nodeCount, 600)
    client1.stop()

    // Wait briefly for detached cache write to land on disk.
    let cachedOnDisk = await waitUntil(timeoutSec: 3.0) {
      FileManager.default.fileExists(atPath: tmpDir.path)
    }
    XCTAssertTrue(cachedOnDisk)
    try? await Task.sleep(for: .milliseconds(80))

    // Cold open #2: hydrates instantly from disk cache and gets HTTP 304 Not Modified!
    let bridge2 = CanvasEngineBridge(boardId: boardId, autoStartSync: false)
    let client2 = CanvasSyncClient(
      bridge: bridge2,
      serverBaseURL: "http://127.0.0.1:\(port)",
      snapshotCache: cache,
      enableHttpSnapshotHydration: true,
      initialBackoffSec: 5.0,
      maxBackoffSec: 8.0
    )
    defer { client2.stop() }
    client2.start()

    let hit304 = await waitUntil(timeoutSec: 5.0) {
      client2.diskCacheHydrationCount == 1 && client2.httpSnapshotNotModifiedCount == 1
    }
    XCTAssertTrue(hit304, "Second open must hydrate from disk cache and receive HTTP 304")
    XCTAssertEqual(client2.httpSnapshotFetchCount, 0)
    XCTAssertEqual(bridge2.lastSeenSeq(), 24)
    let snap2 = bridge2.prepareFrameSnapshot(viewportW: 1024, viewportH: 768, dpr: 2.0, isDark: false)
    XCTAssertEqual(snap2.nodeCount, 600)
  }

  /// Freeze-prevention contract: pending OCR is strictly chunked (`limit: 32`) and applied via
  /// ONE atomic `applyInkOcrBatch` patch instead of spamming hundreds of individual WS frames.
  func testChunkedAtomicOcrBatchingAndNoRequeue() {
    let boardId = "brd_ocr_chunk"
    let payload = makeInkSnapshotPayload(boardId: boardId, serverSeq: 5, strokeCount: 50, pointsPerStroke: 6)
    let bridge = CanvasEngineBridge(boardId: boardId, autoStartSync: false)
    bridge.syncConnected()
    _ = bridge.drainSyncOutbox()
    XCTAssertTrue(bridge.receiveSyncMsg(String(decoding: payload, as: UTF8.self)))
    _ = bridge.drainSyncOutbox()

    XCTAssertEqual(bridge.pendingOcrCount(), 50)
    let chunk = bridge.pendingOcrStrokes(limit: 32)
    XCTAssertEqual(chunk.count, 32)

    let nowMs: Int64 = 1_700_000_000_500
    let batch = chunk.enumerated().map { idx, stroke in
      CanvasInkOcrPayload(
        node_id: stroke.node_id,
        ocr_text: idx == 0 ? "GoodNotes title" : "",
        confidence: 0.92,
        lang: "en-US",
        updated_at_ms: nowMs
      )
    }
    let applied = bridge.applyInkOcrBatch(batch)
    XCTAssertEqual(applied, 32)
    XCTAssertEqual(bridge.pendingOcrCount(), 18, "Processed strokes including empty companions must never re-queue")

    let outbox = bridge.drainSyncOutbox()
    XCTAssertEqual(outbox.count, 1, "Batch OCR must emit ONE atomic PushPatch instead of 32 separate patches")
  }
}

/// Minimal in-process TCP HTTP/1.1 server serving `GET /api/snapshot/{id}` with `CANV1` + `ETag` `304`.
private final class LoopbackHttpSnapshotServer: @unchecked Sendable {
  private let queue = DispatchQueue(label: "dev.vin.canvas.tests.loopback-http-snap")
  private let canv1Bytes: Data
  private let etag: String
  private let serverSeq: Int
  private var listener: NWListener?

  init(canv1Bytes: Data, etag: String, serverSeq: Int) {
    self.canv1Bytes = canv1Bytes
    self.etag = etag
    self.serverSeq = serverSeq
  }

  func start() async throws -> UInt16 {
    let params = NWParameters.tcp
    params.allowLocalEndpointReuse = true
    let listener = try NWListener(using: params, on: .any)
    self.listener = listener
    listener.newConnectionHandler = { [weak self] conn in
      self?.handle(conn)
    }
    return try await withCheckedThrowingContinuation { continuation in
      let flag = LockedFlag()
      listener.stateUpdateHandler = { state in
        switch state {
        case .ready:
          guard flag.trySet() else { return }
          if let port = listener.port?.rawValue {
            continuation.resume(returning: port)
          }
        case .failed(let error):
          guard flag.trySet() else { return }
          continuation.resume(throwing: error)
        default:
          break
        }
      }
      listener.start(queue: queue)
    }
  }

  func stop() {
    listener?.cancel()
    listener = nil
  }

  private func handle(_ conn: NWConnection) {
    conn.start(queue: queue)
    conn.receive(minimumIncompleteLength: 1, maximumLength: 16384) { [weak self] data, _, _, _ in
      guard let self, let data, let req = String(data: data, encoding: .utf8) else {
        conn.cancel()
        return
      }
      let lines = req.components(separatedBy: "\r\n")
      let firstLine = lines.first ?? ""
      if firstLine.contains("/api/snapshot/") {
        let inm = lines.first { $0.lowercased().hasPrefix("if-none-match:") }
        if let inm, inm.contains(self.etag) {
          let resp = "HTTP/1.1 304 Not Modified\r\nETag: \(self.etag)\r\nX-Canvas-Server-Seq: \(self.serverSeq)\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
          conn.send(content: Data(resp.utf8), completion: .contentProcessed { _ in conn.cancel() })
        } else {
          let head = "HTTP/1.1 200 OK\r\nContent-Type: \(CanvasSyncClient.snapshotBinMime)\r\nETag: \(self.etag)\r\nX-Canvas-Server-Seq: \(self.serverSeq)\r\nContent-Length: \(self.canv1Bytes.count)\r\nConnection: close\r\n\r\n"
          var full = Data(head.utf8)
          full.append(self.canv1Bytes)
          conn.send(content: full, completion: .contentProcessed { _ in conn.cancel() })
        }
      } else {
        let resp = "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
        conn.send(content: Data(resp.utf8), completion: .contentProcessed { _ in conn.cancel() })
      }
    }
  }
}
