import Foundation

enum DevStressPreset: String, CaseIterable, Sendable, Equatable {
  case standard
  case mega

  static let standardBoardId = "dev:perf-stress"
  static let megaBoardId = "dev:perf-stress-mega"

  var boardId: String {
    switch self {
    case .standard: Self.standardBoardId
    case .mega: Self.megaBoardId
    }
  }

  var title: String {
    switch self {
    case .standard: "Perf Stress Benchmark (Virtual)"
    case .mega: "Mega 10x Stress Benchmark (Virtual)"
    }
  }

  static func from(boardId: String) -> DevStressPreset? {
    if boardId == standardBoardId { return .standard }
    if boardId == megaBoardId { return .mega }
    return nil
  }

  static func isVirtualBoardId(_ boardId: String) -> Bool {
    from(boardId: boardId) != nil
  }

  static func title(forBoardId boardId: String) -> String? {
    from(boardId: boardId)?.title
  }
}

struct DevStressScenePayload: Sendable {
  let snapshotJson: String
  let texts: [(id: String, text: String)]
  let nodeCount: Int
}

/// Thin Swift adapter over canonical Rust `canvas-client::dev_stress` (`standard` 1x and `mega` 10x).
enum DevStressSceneBuilder {
  static func build(preset: DevStressPreset, blobHashes: [String]) -> DevStressScenePayload {
    let hashesData = (try? JSONSerialization.data(withJSONObject: blobHashes)) ?? Data("[]".utf8)
    let hashesJson = String(data: hashesData, encoding: .utf8) ?? "[]"
    let rawJson =
      CanvasClientFFI.staticCallRaw(
        "build_dev_stress_scene",
        ["preset": preset.rawValue, "blob_hashes_json": hashesJson]
      ) ?? "{}"
    guard let parsed = try? JSONSerialization.jsonObject(with: Data(rawJson.utf8)) as? [String: Any],
      let nodes = parsed["nodes"] as? [Any]
    else {
      return DevStressScenePayload(snapshotJson: "{}", texts: [], nodeCount: 0)
    }
    let rawTexts = parsed["texts"] as? [[String: Any]] ?? []
    let texts: [(id: String, text: String)] = rawTexts.compactMap { entry in
      guard let id = entry["id"] as? String, let text = entry["text"] as? String else { return nil }
      return (id: id, text: text)
    }
    let snapshotObj: [String: Any] = [
      "type": "snapshot",
      "board_id": preset.boardId,
      "server_seq": 1,
      "nodes": nodes,
      "acked_ops": [],
    ]
    let jsonData = (try? JSONSerialization.data(withJSONObject: snapshotObj)) ?? Data()
    let json = String(data: jsonData, encoding: .utf8) ?? "{}"
    return DevStressScenePayload(snapshotJson: json, texts: texts, nodeCount: nodes.count)
  }
}
