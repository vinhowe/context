import Foundation

/// Persistent disk cache storing `CANV1` (`postcard` + `lz4_flex`) binary board snapshots
/// off the main thread for instant cold open, offline viewing, and `ETag` `304` validation.
actor BoardSnapshotCache {
  static let shared = BoardSnapshotCache()

  private let directoryURL: URL
  private let maxTotalBytes: Int

  init(directoryURL: URL? = nil, maxTotalBytes: Int = 128 * 1024 * 1024) {
    if let directoryURL {
      self.directoryURL = directoryURL
    } else {
      let caches =
        FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first
        ?? FileManager.default.temporaryDirectory
      self.directoryURL = caches.appendingPathComponent("CanvasSnapshots", isDirectory: true)
    }
    self.maxTotalBytes = maxTotalBytes
  }

  private func fileURL(for boardId: String) -> URL {
    // Hex-encode UTF-8 boardId so arbitrary board IDs never collide or traverse directories.
    let hex = boardId.utf8.map { String(format: "%02x", $0) }.joined()
    return directoryURL.appendingPathComponent("\(hex).canv", isDirectory: false)
  }

  func load(boardId: String) -> Data? {
    let url = fileURL(for: boardId)
    guard let data = try? Data(contentsOf: url), data.count >= 9 else {
      return nil
    }
    // Validate `CANV` magic prefix before handing to Rust.
    guard data[0] == 0x43, data[1] == 0x41, data[2] == 0x4E, data[3] == 0x56 else {
      try? FileManager.default.removeItem(at: url)
      return nil
    }
    return data
  }

  func save(boardId: String, data: Data) {
    guard data.count >= 9, data[0] == 0x43, data[1] == 0x41, data[2] == 0x4E, data[3] == 0x56 else {
      return
    }
    let fm = FileManager.default
    try? fm.createDirectory(at: directoryURL, withIntermediateDirectories: true)
    let url = fileURL(for: boardId)
    try? data.write(to: url, options: .atomic)
    evictIfNeeded()
  }

  func remove(boardId: String) {
    try? FileManager.default.removeItem(at: fileURL(for: boardId))
  }

  private func evictIfNeeded() {
    let fm = FileManager.default
    guard
      let urls = try? fm.contentsOfDirectory(
        at: directoryURL,
        includingPropertiesForKeys: [.contentModificationDateKey, .fileSizeKey],
        options: [.skipsHiddenFiles]
      )
    else {
      return
    }
    var entries: [(url: URL, size: Int, mtime: Date)] = []
    var totalBytes = 0
    for url in urls where url.pathExtension == "canv" {
      let vals = try? url.resourceValues(forKeys: [.contentModificationDateKey, .fileSizeKey])
      let size = vals?.fileSize ?? 0
      let mtime = vals?.contentModificationDate ?? .distantPast
      totalBytes += size
      entries.append((url, size, mtime))
    }
    guard totalBytes > maxTotalBytes else { return }
    entries.sort { $0.mtime < $1.mtime }
    for entry in entries {
      try? fm.removeItem(at: entry.url)
      totalBytes -= entry.size
      if totalBytes <= maxTotalBytes {
        break
      }
    }
  }
}
