import CryptoKit
import Foundation
import Observation
import SwiftUI
import UIKit

enum ReviewSyncState: Equatable, Sendable {
  case idle
  case syncing
  case offline
  case error(String)

  var label: String {
    switch self {
    case .idle: "Synced"
    case .syncing: "Syncing..."
    case .offline: "Offline"
    case .error: "Sync error"
    }
  }
}

/// Offline-first SwiftUI store synced with `context-hub` (`/issues/ops` and `/issues/assets/<sha>.<ext>`).
/// Keeps local `ops.jsonl` + content-addressed images in Application Support so capture works offline.
@MainActor
@Observable
final class ReviewStore {
  static let defaultHubURL: String = {
    let raw = (Bundle.main.object(forInfoDictionaryKey: "CanvasDefaultHubURL") as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    return raw.isEmpty ? "http://127.0.0.1:9330" : raw
  }()
  private static let hubDefaultsKey = "context.review.hubURL"

  var reviewMode: Bool = false
  var isSheetOpen: Bool = false
  var isCapturingRegion: Bool = false
  var startRegionCaptureInVideoMode: Bool = false
  var selectedCopyId: String?

  // Persistent issue draft state (survives sheet dismiss/reopen across multi-shot captures).
  var draftTitle: String = ""
  var draftIntent: FeedbackIntent = .change
  var draftLater: Bool = false
  var draftCreateMore: Bool = false
  var draftQueuedCount: Int = 0
  var pendingAttachments: [PendingReviewAttachment] = []
  var activeAttachmentId: UUID?

  // Active region/video capture session context.
  var captureTarget: CaptureSessionTarget = .fresh
  var regionBackdropPNG: Data?
  var preSheetSnapshotPNG: Data?

  let videoRecorder = AreaVideoRecorder()

  var isRecordingVideo: Bool {
    videoRecorder.isRecording
  }

  private(set) var issues: [ProjectedIssue] = []
  private(set) var catalog: [String: CopyEntry] = [:]
  private(set) var syncState: ReviewSyncState = .idle
  private(set) var lastSyncAt: Date?
  private(set) var buildSummary: BuildInfoSummary?
  private(set) var buildSummaryLoading: Bool = false

  var hubURL: String {
    didSet {
      UserDefaults.standard.set(hubURL, forKey: Self.hubDefaultsKey)
    }
  }

  @ObservationIgnored private let baseDir: URL
  @ObservationIgnored private let opsURL: URL
  @ObservationIgnored private let assetsDir: URL
  @ObservationIgnored private let unsentAssetsURL: URL
  @ObservationIgnored private let cursorURL: URL
  @ObservationIgnored private let baseCatalog: [String: CopyEntry]
  @ObservationIgnored private var ops: [IssueOp] = []
  @ObservationIgnored private var unsentAssets: [String] = []
  @ObservationIgnored private var cursor: Int = 0
  @ObservationIgnored private var syncing: Bool = false
  @ObservationIgnored var deferredCaptureTask: Task<Void, Never>?
  @ObservationIgnored var perfContextProvider: (@MainActor () -> String?)?

  private let deviceName: String = UIDevice.current.name.lowercased().replacingOccurrences(of: " ", with: "-")
  private let actorName: String = "vin"
  private static func readPlistString(_ key: String) -> String? {
    guard let raw = Bundle.main.object(forInfoDictionaryKey: key) as? String else { return nil }
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    return trimmed.isEmpty || trimmed.hasPrefix("$(") ? nil : trimmed
  }

  let buildCommit: String? = ReviewStore.readPlistString("BuildCommit")
  let buildBranch: String? = ReviewStore.readPlistString("BuildBranch")
  let buildDirty: Bool = ReviewStore.readPlistString("BuildDirty") == "1"

  var buildDisplayLabel: String? {
    if let branch = buildBranch, !branch.isEmpty { return branch }
    if let commit = buildCommit, !commit.isEmpty { return String(commit.prefix(7)) }
    return nil
  }

  var isOffMainBuild: Bool {
    if buildDirty { return true }
    if let branch = buildBranch { return branch != "main" }
    return false
  }

  init() {
    let savedHub = UserDefaults.standard.string(forKey: Self.hubDefaultsKey)
    self.hubURL = (savedHub?.isEmpty == false ? savedHub : nil) ?? Self.defaultHubURL

    let appSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
    self.baseDir = appSupport.appendingPathComponent("context-issues", isDirectory: true)
    self.opsURL = baseDir.appendingPathComponent("ops.jsonl")
    self.assetsDir = baseDir.appendingPathComponent("assets", isDirectory: true)
    self.unsentAssetsURL = baseDir.appendingPathComponent("unsent-assets.json")
    self.cursorURL = baseDir.appendingPathComponent("sync-cursor.json")
    self.baseCatalog = Self.loadBundledCatalog()

    try? FileManager.default.createDirectory(at: assetsDir, withIntermediateDirectories: true)
    self.ops = Self.readLocalOps(from: opsURL)
    self.unsentAssets = Self.readJSON([String].self, from: unsentAssetsURL) ?? []
    self.cursor = Self.readJSON(Int.self, from: cursorURL) ?? 0
    reproject()
  }

  var openIssues: [ProjectedIssue] {
    issues.filter { $0.status == .open || $0.status == .in_progress || $0.status == .later || $0.status == .verify }
  }

  var ipadOpenCount: Int {
    issues.filter { $0.app == "canvas-ipad" && ($0.status == .open || $0.status == .in_progress) }.count
  }

  var canvasCopyIds: [String] {
    catalog.keys
      .filter { !$0.hasPrefix("sidebar.") && !$0.hasPrefix("agents.") }
      .sorted { a, b in
        let da = (catalog[a]?.status ?? .draft) == .draft
        let db = (catalog[b]?.status ?? .draft) == .draft
        return da != db ? da : a < b
      }
  }

  func entry(id: String) -> CopyEntry? {
    catalog[id]
  }

  func text(id: String, fallback: String, params: [String: String] = [:]) -> String {
    let template = entry(id: id)?.template ?? fallback
    return Self.interpolate(template, params: params)
  }

  nonisolated static func interpolate(_ template: String, params: [String: String]) -> String {
    guard !params.isEmpty else { return template }
    var out = template
    for (key, value) in params {
      out = out.replacingOccurrences(of: "{\(key)}", with: value)
    }
    return out
  }

  func localAssetURL(for attachment: IssueAttachment) -> URL {
    assetsDir.appendingPathComponent(attachment.fileName)
  }

  // MARK: - Local Mutations (Offline-First)

  func createIssue(
    title: String,
    intent: FeedbackIntent,
    later: Bool,
    copyId: String? = nil,
    attachments encoded: [EncodedReviewAttachment] = [],
    viewport: CGSize? = nil
  ) {
    let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
    let cleanTitle = trimmed.isEmpty ? "\(intent.rawValue) this control" : trimmed
    let storedAttachments: [IssueAttachment] = encoded.compactMap { item in
      guard !item.data.isEmpty else { return nil }
      return storeLocalAsset(data: item.data, ext: item.ext)
    }
    let vp = viewport.map { IssueViewport(w: Int($0.width.rounded()), h: Int($0.height.rounded())) }
    let ctx = IssueContext(
      device: deviceName,
      branch: buildBranch,
      commit: buildCommit,
      copyId: copyId,
      viewport: vp
    )
    var op = IssueOp(
      opId: Self.newOpId(),
      at: Self.isoNow(),
      actor: actorName,
      device: deviceName,
      type: "create"
    )
    op.issueId = Self.newIssueId()
    op.title = cleanTitle
    op.body = perfContextProvider?()
    op.status = later ? IssueStatus.later.rawValue : IssueStatus.open.rawValue
    op.app = "canvas-ipad"
    op.tags = [intent.rawValue]
    op.context = ctx
    op.attachments = storedAttachments.isEmpty ? nil : storedAttachments

    appendOps([op])
    Task { await sync() }
  }

  func dismissIssue(id: String) {
    var op = IssueOp(
      opId: Self.newOpId(),
      at: Self.isoNow(),
      actor: actorName,
      device: deviceName,
      type: "update"
    )
    op.issueId = id
    op.status = IssueStatus.dismissed.rawValue
    appendOps([op])
    Task { await sync() }
  }

  func saveCopy(
    id: String,
    status: CopyStatus,
    template: String? = nil,
    variants: [String: String]? = nil
  ) {
    var op = IssueOp(
      opId: Self.newOpId(),
      at: Self.isoNow(),
      actor: actorName,
      device: deviceName,
      type: "copy"
    )
    op.copyId = id
    op.status = status.rawValue
    op.template = template
    op.variants = variants
    op.app = "canvas-ipad"
    appendOps([op])
    Task { await sync() }
  }

  func captureKeyWindowPNG() -> Data? {
    let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
    guard let window = scenes.first(where: { $0.activationState == .foregroundActive })?.keyWindow
      ?? scenes.first?.windows.first
    else { return nil }
    let renderer = UIGraphicsImageRenderer(bounds: window.bounds)
    let image = renderer.image { _ in
      window.drawHierarchy(in: window.bounds, afterScreenUpdates: false)
    }
    return image.pngData()
  }

  // MARK: - Sync with context-hub (/issues/ops & /issues/assets)

  func sync() async {
    let trimmedBase = hubURL.trimmingCharacters(in: .whitespacesAndNewlines).trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    guard !syncing, !trimmedBase.isEmpty else { return }
    syncing = true
    syncState = .syncing
    defer { syncing = false }

    do {
      await reportDeployment(baseURL: trimmedBase)
      try await flushUnsentAssets(baseURL: trimmedBase)
      if !ops.isEmpty {
        try await pushOps(baseURL: trimmedBase, batch: ops)
      }
      let pulled = try await pullOps(baseURL: trimmedBase, after: cursor)
      if !pulled.ops.isEmpty {
        appendOps(pulled.ops)
      }
      if pulled.cursor > cursor {
        cursor = pulled.cursor
        Self.writeJSON(cursor, to: cursorURL)
      }
      lastSyncAt = Date()
      syncState = .idle
    } catch {
      syncState = .offline
    }
  }

  private func storeLocalAsset(data: Data, ext: String) -> IssueAttachment {
    let digest = SHA256.hash(data: data)
    let sha = digest.map { String(format: "%02x", $0) }.joined()
    let cleanExt = ext.lowercased().filter { $0.isLetter || $0.isNumber }
    let finalExt = cleanExt.isEmpty ? "png" : String(cleanExt.prefix(8))
    let att = IssueAttachment(sha: sha, ext: finalExt)
    let dest = localAssetURL(for: att)
    if !FileManager.default.fileExists(atPath: dest.path) {
      try? data.write(to: dest, options: .atomic)
    }
    if !unsentAssets.contains(att.fileName) {
      unsentAssets.append(att.fileName)
      Self.writeJSON(unsentAssets, to: unsentAssetsURL)
    }
    return att
  }

  private func flushUnsentAssets(baseURL: String) async throws {
    guard !unsentAssets.isEmpty else { return }
    var remaining: [String] = []
    for name in unsentAssets {
      let fileURL = assetsDir.appendingPathComponent(name)
      guard let bytes = try? Data(contentsOf: fileURL) else { continue }
      guard let url = URL(string: "\(baseURL)/issues/assets/\(name)") else { continue }

      var headReq = URLRequest(url: url)
      headReq.httpMethod = "HEAD"
      headReq.timeoutInterval = 8
      let (_, headResp) = try await URLSession.shared.data(for: headReq)
      if (headResp as? HTTPURLResponse)?.statusCode == 200 { continue }

      var putReq = URLRequest(url: url)
      putReq.httpMethod = "PUT"
      putReq.httpBody = bytes
      putReq.timeoutInterval = 60
      let (_, putResp) = try await URLSession.shared.data(for: putReq)
      let code = (putResp as? HTTPURLResponse)?.statusCode ?? 500
      if code != 200 && code != 201 {
        remaining.append(name)
      }
    }
    unsentAssets = remaining
    Self.writeJSON(unsentAssets, to: unsentAssetsURL)
  }

  private struct DeploymentBody: Encodable {
    let app: String
    let device: String
    let runningSha: String
    let runningBranch: String?
  }

  private func reportDeployment(baseURL: String) async {
    guard let sha = buildCommit, !sha.isEmpty,
      let url = URL(string: "\(baseURL)/issues/deployments")
    else { return }
    var req = URLRequest(url: url)
    req.httpMethod = "POST"
    req.setValue("application/json", forHTTPHeaderField: "content-type")
    req.timeoutInterval = 5
    let payload = DeploymentBody(app: "canvas-ipad", device: deviceName, runningSha: sha, runningBranch: buildBranch)
    guard let body = try? JSONEncoder().encode(payload) else { return }
    req.httpBody = body
    _ = try? await URLSession.shared.data(for: req)
  }

  func refreshBuildSummary() async {
    guard let sha = buildCommit, !sha.isEmpty else {
      buildSummary = nil
      return
    }
    let base = hubURL.trimmingCharacters(in: .whitespacesAndNewlines).trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    guard !base.isEmpty,
      var comps = URLComponents(string: "\(base)/issues/build-info")
    else {
      buildSummary = nil
      return
    }
    comps.queryItems = [
      URLQueryItem(name: "sha", value: sha),
      URLQueryItem(name: "app", value: "canvas-ipad"),
    ]
    guard let url = comps.url else { return }
    buildSummaryLoading = true
    defer { buildSummaryLoading = false }
    var req = URLRequest(url: url)
    req.timeoutInterval = 5
    do {
      let (data, resp) = try await URLSession.shared.data(for: req)
      guard (resp as? HTTPURLResponse)?.statusCode == 200 else {
        buildSummary = nil
        return
      }
      buildSummary = try JSONDecoder().decode(BuildInfoSummary.self, from: data)
    } catch {
      buildSummary = nil
    }
  }

  private struct PushBody: Encodable {
    let ops: [IssueOp]
  }

  private struct PullResponse: Decodable {
    let ops: [IssueOp]
    let cursor: Int
  }

  private func pushOps(baseURL: String, batch: [IssueOp]) async throws {
    guard let url = URL(string: "\(baseURL)/issues/ops") else { return }
    var req = URLRequest(url: url)
    req.httpMethod = "POST"
    req.setValue("application/json", forHTTPHeaderField: "content-type")
    req.httpBody = try JSONEncoder().encode(PushBody(ops: batch))
    req.timeoutInterval = 10
    let (_, resp) = try await URLSession.shared.data(for: req)
    guard let code = (resp as? HTTPURLResponse)?.statusCode, (200..<300).contains(code) else {
      throw URLError(.badServerResponse)
    }
  }

  private func pullOps(baseURL: String, after: Int) async throws -> PullResponse {
    guard let url = URL(string: "\(baseURL)/issues/ops?after=\(after)") else {
      return PullResponse(ops: [], cursor: after)
    }
    var req = URLRequest(url: url)
    req.timeoutInterval = 10
    let (data, resp) = try await URLSession.shared.data(for: req)
    guard let code = (resp as? HTTPURLResponse)?.statusCode, (200..<300).contains(code) else {
      throw URLError(.badServerResponse)
    }
    return try JSONDecoder().decode(PullResponse.self, from: data)
  }

  private func appendOps(_ incoming: [IssueOp]) {
    let seen = Set(ops.map(\.opId))
    var fresh: [IssueOp] = []
    var localSeen = seen
    for op in incoming where !localSeen.contains(op.opId) {
      localSeen.insert(op.opId)
      fresh.append(op)
    }
    guard !fresh.isEmpty else { return }
    ops.append(contentsOf: fresh)
    Self.persistOps(ops, to: opsURL)
    reproject()
  }

  private func reproject() {
    let projected = ReviewProjection.project(ops: ops, baseCatalog: baseCatalog)
    issues = projected.issues
    catalog = projected.copy
  }

  // MARK: - Helpers

  private static func loadBundledCatalog() -> [String: CopyEntry] {
    guard let url = Bundle.main.url(forResource: "Catalog", withExtension: "json"),
      let data = try? Data(contentsOf: url),
      let decoded = try? JSONDecoder().decode([String: CopyEntry].self, from: data)
    else { return [:] }
    return decoded
  }

  private static func readLocalOps(from url: URL) -> [IssueOp] {
    guard let raw = try? String(contentsOf: url, encoding: .utf8) else { return [] }
    let decoder = JSONDecoder()
    var out: [IssueOp] = []
    for line in raw.components(separatedBy: .newlines) {
      let trimmed = line.trimmingCharacters(in: .whitespaces)
      guard !trimmed.isEmpty,
        let data = trimmed.data(using: .utf8),
        let op = try? decoder.decode(IssueOp.self, from: data)
      else { continue }
      out.append(op)
    }
    return out
  }

  private static func persistOps(_ ops: [IssueOp], to url: URL) {
    let encoder = JSONEncoder()
    let lines = ops.compactMap { op -> String? in
      guard let data = try? encoder.encode(op) else { return nil }
      return String(data: data, encoding: .utf8)
    }
    let text = lines.isEmpty ? "" : lines.joined(separator: "\n") + "\n"
    try? text.data(using: .utf8)?.write(to: url, options: .atomic)
  }

  private static func readJSON<T: Decodable>(_ type: T.Type, from url: URL) -> T? {
    guard let data = try? Data(contentsOf: url) else { return nil }
    return try? JSONDecoder().decode(type, from: data)
  }

  private static func writeJSON<T: Encodable>(_ value: T, to url: URL) {
    guard let data = try? JSONEncoder().encode(value) else { return }
    try? data.write(to: url, options: .atomic)
  }

  private static func isoNow() -> String {
    let fmt = ISO8601DateFormatter()
    fmt.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return fmt.string(from: Date())
  }

  private static func newIssueId() -> String {
    let hex = UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased().prefix(6)
    return "ctx-\(hex)"
  }

  private static func newOpId() -> String {
    let ts = String(Int(Date().timeIntervalSince1970 * 1000), radix: 36)
    let hex = UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased().prefix(8)
    return "op-\(ts)-\(hex)"
  }
}
