import CryptoKit
import Foundation
import Observation
import UIKit

enum ReviewSyncState: Equatable, Sendable {
  case idle
  case syncing
  case offline

  var label: String {
    switch self {
    case .idle: "Synced"
    case .syncing: "Syncing..."
    case .offline: "Offline"
    }
  }
}

/// Slim offline-outbox store for filing iPad issues (`POST /issues/ops` + `HEAD`/`PUT /issues/assets`),
/// reading the bundled copy catalog (`Catalog.json`), and inspecting running build ancestry (`GET /issues/build-info`).
@MainActor
@Observable
final class ReviewStore {
  static let defaultHubURL: String = {
    let raw =
      (Bundle.main.object(forInfoDictionaryKey: "CanvasDefaultHubURL") as? String)?
      .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    return raw.isEmpty ? "http://127.0.0.1:9330" : raw
  }()
  private static let hubDefaultsKey = "context.review.hubURL"

  var isSheetOpen: Bool = false
  var isCapturingRegion: Bool = false
  var startRegionCaptureInVideoMode: Bool = false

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

  private(set) var outboxOps: [CreateIssueOp] = []
  private(set) var syncState: ReviewSyncState = .idle
  private(set) var lastSyncAt: Date?
  private(set) var buildSummary: BuildInfoSummary?
  private(set) var buildSummaryLoading: Bool = false

  var pendingOutboxCount: Int {
    outboxOps.count
  }

  var hubURL: String {
    didSet {
      UserDefaults.standard.set(hubURL, forKey: Self.hubDefaultsKey)
    }
  }

  @ObservationIgnored private let outboxOpsURL: URL
  @ObservationIgnored private let assetsDir: URL
  @ObservationIgnored private let unsentAssetsURL: URL
  @ObservationIgnored private let catalog: [String: CopyEntry]
  @ObservationIgnored private var unsentAssets: [String] = []
  @ObservationIgnored private var syncing: Bool = false
  @ObservationIgnored private var needsResync: Bool = false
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
    let baseDir = appSupport.appendingPathComponent("context-issues", isDirectory: true)
    self.outboxOpsURL = baseDir.appendingPathComponent("outbox-ops.json")
    self.assetsDir = baseDir.appendingPathComponent("assets", isDirectory: true)
    self.unsentAssetsURL = baseDir.appendingPathComponent("unsent-assets.json")
    self.catalog = Self.loadBundledCatalog()

    try? FileManager.default.createDirectory(at: assetsDir, withIntermediateDirectories: true)
    self.outboxOps = Self.readJSON([CreateIssueOp].self, from: outboxOpsURL) ?? []
    self.unsentAssets = Self.readJSON([String].self, from: unsentAssetsURL) ?? []
  }

  private static let bundledCatalog: [String: CopyEntry] = loadBundledCatalog()

  static func entry(id: String) -> CopyEntry? {
    bundledCatalog[id]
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

  // MARK: - Local Outbox Mutations (Offline-First)

  func createIssue(
    title: String,
    intent: FeedbackIntent,
    later: Bool,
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
    let op = CreateIssueOp(
      opId: Self.newOpId(),
      at: Self.isoNow(),
      actor: actorName,
      device: deviceName,
      type: "create",
      issueId: Self.newIssueId(),
      title: cleanTitle,
      body: perfContextProvider?(),
      status: later ? "later" : "open",
      app: "canvas-ipad",
      tags: [intent.rawValue],
      context: IssueContext(
        device: deviceName,
        branch: buildBranch,
        commit: buildCommit,
        viewport: vp
      ),
      attachments: storedAttachments.isEmpty ? nil : storedAttachments
    )

    outboxOps.append(op)
    Self.writeJSON(outboxOps, to: outboxOpsURL)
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

  // MARK: - Outbox Flush to context-hub (/issues/ops & /issues/assets)

  func sync() async {
    let trimmedBase = hubURL.trimmingCharacters(in: .whitespacesAndNewlines)
      .trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    guard !trimmedBase.isEmpty else { return }
    if syncing {
      needsResync = true
      return
    }
    syncing = true
    syncState = .syncing
    defer { syncing = false }

    do {
      repeat {
        needsResync = false
        await reportDeployment(baseURL: trimmedBase)
        try await flushUnsentAssets(baseURL: trimmedBase)
        let batch = outboxOps
        if !batch.isEmpty {
          try await pushOps(baseURL: trimmedBase, batch: batch)
          let sentIds = Set(batch.map(\.opId))
          outboxOps.removeAll { sentIds.contains($0.opId) }
          Self.writeJSON(outboxOps, to: outboxOpsURL)
        }
      } while needsResync
      lastSyncAt = Date()
      syncState = .idle
    } catch {
      needsResync = false
      syncState = .offline
    }
  }

  private func storeLocalAsset(data: Data, ext: String) -> IssueAttachment {
    let digest = SHA256.hash(data: data)
    let sha = digest.map { String(format: "%02x", $0) }.joined()
    let cleanExt = ext.lowercased().filter { $0.isLetter || $0.isNumber }
    let finalExt = cleanExt.isEmpty ? "png" : String(cleanExt.prefix(8))
    let att = IssueAttachment(sha: sha, ext: finalExt)
    let dest = assetsDir.appendingPathComponent(att.fileName)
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
    let batch = unsentAssets
    guard !batch.isEmpty else { return }
    var uploaded: Set<String> = []
    defer { removeUploadedAssets(uploaded) }
    for name in batch {
      let fileURL = assetsDir.appendingPathComponent(name)
      guard let bytes = try? Data(contentsOf: fileURL) else {
        uploaded.insert(name)
        continue
      }
      guard let url = URL(string: "\(baseURL)/issues/assets/\(name)") else { continue }

      var headReq = URLRequest(url: url)
      headReq.httpMethod = "HEAD"
      headReq.timeoutInterval = 8
      let (_, headResp) = try await URLSession.shared.data(for: headReq)
      if (headResp as? HTTPURLResponse)?.statusCode == 200 {
        uploaded.insert(name)
        try? FileManager.default.removeItem(at: fileURL)
        continue
      }

      var putReq = URLRequest(url: url)
      putReq.httpMethod = "PUT"
      putReq.httpBody = bytes
      putReq.timeoutInterval = 60
      let (_, putResp) = try await URLSession.shared.data(for: putReq)
      let code = (putResp as? HTTPURLResponse)?.statusCode ?? 500
      guard code == 200 || code == 201 else {
        throw URLError(.badServerResponse)
      }
      uploaded.insert(name)
      try? FileManager.default.removeItem(at: fileURL)
    }
  }

  private func removeUploadedAssets(_ uploaded: Set<String>) {
    guard !uploaded.isEmpty else { return }
    unsentAssets.removeAll { uploaded.contains($0) }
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
    let base = hubURL.trimmingCharacters(in: .whitespacesAndNewlines)
      .trimmingCharacters(in: CharacterSet(charactersIn: "/"))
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
    let ops: [CreateIssueOp]
  }

  private func pushOps(baseURL: String, batch: [CreateIssueOp]) async throws {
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

  // MARK: - Helpers

  private static func loadBundledCatalog() -> [String: CopyEntry] {
    guard let url = Bundle.main.url(forResource: "Catalog", withExtension: "json"),
      let data = try? Data(contentsOf: url),
      let decoded = try? JSONDecoder().decode([String: CopyEntry].self, from: data)
    else { return [:] }
    return decoded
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
