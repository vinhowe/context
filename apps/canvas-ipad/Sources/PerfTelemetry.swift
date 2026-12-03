import Foundation
import os
import UIKit

/// Zero-allocation value bag carrying per-phase CPU timings from `MetalCanvasRenderer.draw(in:)`;
/// formatted into `PerfHitchSample.render_phase` only when a frame exceeds the hitch budget.
struct MetalFramePhaseTimings: Sendable {
  let semMs: Double
  let drwMs: Double
  let imgMs: Double
  let encMs: Double
  let lumMs: Double
  let dispMs: Double
  let ops: Int
  let quads: Int
  let semDrops: Int
  let maxHz: Int
  let lowPower: Bool
  let interacting: Bool

  func formatPhase() -> String {
    String(
      format: "sem=%.1f drw=%.1f img=%.1f enc=%.1f lum=%.1f disp=%.1f drop=%d hz=%d lp=%d op=%d q=%d act=%d",
      semMs, drwMs, imgMs, encMs, lumMs, dispMs, semDrops, maxHz, lowPower ? 1 : 0, ops, quads, interacting ? 1 : 0
    )
  }
}

/// Single slow-frame attribution record (wire-compatible with `POST /api/perf`).
struct PerfHitchSample: Identifiable, Codable, Sendable, Equatable {
  let id: UInt64
  let gap_ms: Double
  let input_ms: Double
  let cpu_ms: Double
  let wasm_ms: Double
  let gpu_ms: Double
  let gesture: String
  let zoom: Double
  let render_phase: String?

  enum CodingKeys: String, CodingKey {
    case gap_ms, input_ms, cpu_ms, wasm_ms, gpu_ms, gesture, zoom, render_phase
  }

  init(
    id: UInt64,
    gapMs: Double,
    inputMs: Double,
    cpuMs: Double,
    wasmMs: Double,
    gpuMs: Double,
    gesture: String,
    zoom: Double,
    renderPhase: String? = nil
  ) {
    self.id = id
    self.gap_ms = (gapMs * 10).rounded() / 10
    self.input_ms = (inputMs * 10).rounded() / 10
    self.cpu_ms = (cpuMs * 10).rounded() / 10
    self.wasm_ms = (wasmMs * 10).rounded() / 10
    self.gpu_ms = (gpuMs * 10).rounded() / 10
    self.gesture = gesture
    self.zoom = (zoom * 100).rounded() / 100
    self.render_phase = renderPhase
  }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    self.id = 0
    self.gap_ms = try c.decode(Double.self, forKey: .gap_ms)
    self.input_ms = try c.decodeIfPresent(Double.self, forKey: .input_ms) ?? 0
    self.cpu_ms = try c.decodeIfPresent(Double.self, forKey: .cpu_ms) ?? 0
    self.wasm_ms = try c.decodeIfPresent(Double.self, forKey: .wasm_ms) ?? 0
    self.gpu_ms = try c.decodeIfPresent(Double.self, forKey: .gpu_ms) ?? 0
    self.gesture = try c.decodeIfPresent(String.self, forKey: .gesture) ?? "other"
    self.zoom = try c.decodeIfPresent(Double.self, forKey: .zoom) ?? 1.0
    self.render_phase = try c.decodeIfPresent(String.self, forKey: .render_phase)
  }
}

struct PerfBeaconPayload: Encodable, Sendable {
  let platform: String
  let device: String?
  let commit: String?
  let board_id: String?
  let refresh_hz: Int
  let budget_ms: Double
  let active_ms: Double
  let frames: Int
  let hitch_ms_per_sec: Double
  let worst_1s_hitch_ms_per_sec: Double
  let p50_frame_ms: Double
  let p95_frame_ms: Double
  let p99_frame_ms: Double
  let max_frame_ms: Double
  let p95_input_ms: Double
  let p95_cpu_ms: Double
  let p95_gpu_ms: Double
  let hitch_frames: Int
  let gpu_error_count: Int
  let last_gpu_error: String?
  let top_hitches: [PerfHitchSample]
}

struct GpuCompletionTelemetry: Sendable {
  var lastGpuMs: Double = 0.0
  var errorCount: Int = 0
  var lastError: String? = nil
}

/// Lock-protected latest GPU execution duration & error state written from Metal's completion thread.
final class AtomicGpuDurationBox: Sendable {
  private let lock = OSAllocatedUnfairLock(initialState: GpuCompletionTelemetry())

  func store(_ ms: Double) {
    lock.withLock { $0.lastGpuMs = ms }
  }

  func recordError(_ message: String) {
    lock.withLock { state in
      state.errorCount += 1
      state.lastError = String(message.prefix(160))
    }
  }

  func load() -> Double {
    lock.withLock { $0.lastGpuMs }
  }

  func loadErrors() -> (count: Int, lastError: String?) {
    lock.withLock { ($0.errorCount, $0.lastError) }
  }
}

struct PerfHudSnapshot {
  let samples: [Float]
  let refreshHz: Int
  let budgetMs: Double
  let hitchMsPerSec: Double
  let worst1sHitchMsPerSec: Double
  let p95InputMs: Double
  let lastGpuMs: Double
  let peakFrameMs: Double
  let stutterCount: Int
  let recentHitches: [PerfHitchSample]
}

/// Zero-allocation ring-buffer hitch tracker for 120Hz ProMotion Metal rendering.
/// Tracks Apple-style `ms/s` hitch ratio, worst-1s window, `UIEvent.timestamp` input latency,
/// and actual Metal GPU execution time (`gpuEndTime - gpuStartTime`).
@MainActor
final class MetalPerfTracker {
  private static let ringCapacity = 120
  private static let graphCapacity = 64
  private static let hitchRingCapacity = 20
  private static let activeGapMaxSec: CFTimeInterval = 0.25
  private static let hitchToleranceMs: Double = 1.5
  private static let beaconCooldownSec: CFTimeInterval = 30.0
  private static let minActiveMsForBeacon: Double = 500.0

  private var frameGaps = [Float](repeating: 0, count: MetalPerfTracker.ringCapacity)
  private var inputLats = [Float](repeating: 0, count: MetalPerfTracker.ringCapacity)
  private var cpuTimes = [Float](repeating: 0, count: MetalPerfTracker.ringCapacity)
  private var gpuTimes = [Float](repeating: 0, count: MetalPerfTracker.ringCapacity)
  private var cursor: Int = 0
  private var count: Int = 0
  private var lastFrameTs: CFTimeInterval = 0
  private var pendingInputTs: CFTimeInterval = 0
  private var activeGesture: String = "other"
  private var refreshHz: Int = 120
  private var budgetMs: Double = 8.33
  private var hitchSeq: UInt64 = 0
  private var lastBeaconHitchId: UInt64 = 0
  private var hitchLog: [PerfHitchSample] = []
  private var activeHitchLog: [PerfHitchSample] = []
  private var lastBeaconSentAt: CFTimeInterval = 0
  private var framesSinceLastBeacon: Int = 0

  let gpuDurationBox = AtomicGpuDurationBox()

  private let deviceName: String = UIDevice.current.name
    .lowercased()
    .replacingOccurrences(of: " ", with: "-")
  private let buildCommit: String? = {
    guard let raw = Bundle.main.object(forInfoDictionaryKey: "BuildCommit") as? String else { return nil }
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    return trimmed.isEmpty || trimmed.hasPrefix("$(") ? nil : trimmed
  }()

  func noteWakeFromIdle() {
    lastFrameTs = 0
  }

  func noteInput(timestamp: CFTimeInterval, gesture: String) {
    activeGesture = gesture
    if timestamp > 0 && (pendingInputTs == 0 || timestamp < pendingInputTs) {
      pendingInputTs = timestamp
    }
  }

  func reset() {
    cursor = 0
    count = 0
    lastFrameTs = 0
    pendingInputTs = 0
    hitchLog.removeAll(keepingCapacity: true)
    activeHitchLog.removeAll(keepingCapacity: true)
    lastBeaconHitchId = 0
    framesSinceLastBeacon = 0
  }

  func recordFrame(
    now: CFTimeInterval,
    prepMs: Double,
    cpuEncodeMs: Double,
    zoom: Double,
    preferredFps: Int,
    phases: MetalFramePhaseTimings? = nil
  ) {
    let hz = max(60, min(240, preferredFps))
    refreshHz = hz
    budgetMs = (1000.0 / Double(hz) * 100.0).rounded() / 100.0

    let dt = lastFrameTs > 0 ? now - lastFrameTs : 0
    lastFrameTs = now
    let gapMs: Double =
      (dt > 0 && dt <= Self.activeGapMaxSec) ? dt * 1000.0 : max(cpuEncodeMs, prepMs)

    let rawInSec = pendingInputTs > 0 ? (now - pendingInputTs) : 0
    pendingInputTs = 0
    let inputMs: Double = (rawInSec > 0 && rawInSec <= Self.activeGapMaxSec) ? rawInSec * 1000.0 : 0
    let gpuMs = gpuDurationBox.load()

    frameGaps[cursor] = Float(gapMs)
    inputLats[cursor] = Float(inputMs)
    cpuTimes[cursor] = Float(cpuEncodeMs)
    gpuTimes[cursor] = Float(gpuMs)
    cursor = (cursor + 1) % Self.ringCapacity
    if count < Self.ringCapacity { count += 1 }
    framesSinceLastBeacon += 1

    if gapMs > budgetMs + Self.hitchToleranceMs {
      hitchSeq &+= 1
      let sample = PerfHitchSample(
        id: hitchSeq,
        gapMs: gapMs,
        inputMs: inputMs,
        cpuMs: cpuEncodeMs,
        wasmMs: prepMs,
        gpuMs: gpuMs,
        gesture: activeGesture,
        zoom: zoom,
        renderPhase: phases?.formatPhase()
      )
      hitchLog.append(sample)
      if hitchLog.count > Self.hitchRingCapacity {
        hitchLog.removeFirst(hitchLog.count - Self.hitchRingCapacity)
      }
      if phases?.interacting == true {
        activeHitchLog.append(sample)
        if activeHitchLog.count > 12 {
          activeHitchLog.removeFirst(activeHitchLog.count - 12)
        }
      }
    }
  }

  func hudSnapshot() -> PerfHudSnapshot {
    let graphSamples = chronologicalSlice(frameGaps, maxCount: Self.graphCapacity)
    let hitch = computeHitchMetrics(graphSamples, budgetMs: budgetMs)
    var peak: Float = 0
    for g in graphSamples where g > peak { peak = g }
    return PerfHudSnapshot(
      samples: graphSamples,
      refreshHz: refreshHz,
      budgetMs: budgetMs,
      hitchMsPerSec: hitch.hitchMsPerSec,
      worst1sHitchMsPerSec: hitch.worst1sMsPerSec,
      p95InputMs: percentile(inputLats, count: count, p: 0.95),
      lastGpuMs: gpuDurationBox.load(),
      peakFrameMs: Double(peak),
      stutterCount: hitch.hitchFrames,
      recentHitches: Array(hitchLog.reversed().prefix(6))
    )
  }

  func formatIssueContext() -> String? {
    guard count >= 4 else { return nil }
    let chrono = chronologicalSlice(frameGaps, maxCount: count)
    let hitch = computeHitchMetrics(chrono, budgetMs: budgetMs)
    let p95Frame = percentile(frameGaps, count: count, p: 0.95)
    let p95Input = percentile(inputLats, count: count, p: 0.95)
    let p95Gpu = percentile(gpuTimes, count: count, p: 0.95)
    let base = String(
      format: "[perf] %dHz | hitch %.1fms/s (worst1s %.1fms/s) | p95 %.1fms | inP95 %.1fms | gpuP95 %.1fms",
      refreshHz, hitch.hitchMsPerSec, hitch.worst1sMsPerSec, p95Frame, p95Input, p95Gpu
    )
    let gpuErr = gpuDurationBox.loadErrors()
    let errSuffix =
      gpuErr.count > 0
      ? " | gpuErr=\(gpuErr.count)" + (gpuErr.lastError.map { "(\($0.prefix(60)))" } ?? "")
      : ""
    guard let top = hitchLog.max(by: { $0.gap_ms < $1.gap_ms }) else { return base + errSuffix }
    return base
      + String(
        format: " | top: %@ %.1fms (in %.1f, cpu %.1f, gpu %.1f)",
        top.gesture, top.gap_ms, top.input_ms, top.cpu_ms, top.gpu_ms
      ) + errSuffix
  }

  func flushBeaconIfReady(boardId: String, now: CFTimeInterval, force: Bool = false) {
    let windowFrames = min(count, framesSinceLastBeacon)
    guard windowFrames >= 4 else { return }
    if !force && lastBeaconSentAt > 0 && (now - lastBeaconSentAt) < Self.beaconCooldownSec {
      return
    }
    let chrono = chronologicalSlice(frameGaps, maxCount: windowFrames)
    let hitch = computeHitchMetrics(chrono, budgetMs: budgetMs)
    guard hitch.activeMs >= Self.minActiveMsForBeacon else { return }

    let newHitches = hitchLog.filter { $0.id > lastBeaconHitchId }
    let newActive = activeHitchLog.filter { $0.id > lastBeaconHitchId }
    var top: [PerfHitchSample] = []
    var pickedIds: Set<UInt64> = []
    for s in newActive.sorted(by: { $0.gap_ms > $1.gap_ms }).prefix(2) {
      top.append(s); pickedIds.insert(s.id)
    }
    if let worstCpu = (newActive + newHitches).filter({ !pickedIds.contains($0.id) }).max(by: { $0.cpu_ms < $1.cpu_ms }) {
      top.append(worstCpu); pickedIds.insert(worstCpu.id)
    }
    for s in newHitches.sorted(by: { $0.gap_ms > $1.gap_ms }) where top.count < 5 && !pickedIds.contains(s.id) {
      top.append(s); pickedIds.insert(s.id)
    }
    if let latestId = hitchLog.last?.id {
      lastBeaconHitchId = latestId
    }
    lastBeaconSentAt = now
    framesSinceLastBeacon = 0

    let gpuErr = gpuDurationBox.loadErrors()
    let payload = PerfBeaconPayload(
      platform: "ipad",
      device: deviceName,
      commit: buildCommit,
      board_id: boardId,
      refresh_hz: refreshHz,
      budget_ms: budgetMs,
      active_ms: hitch.activeMs,
      frames: windowFrames,
      hitch_ms_per_sec: hitch.hitchMsPerSec,
      worst_1s_hitch_ms_per_sec: hitch.worst1sMsPerSec,
      p50_frame_ms: percentile(frameGaps, count: windowFrames, p: 0.50),
      p95_frame_ms: percentile(frameGaps, count: windowFrames, p: 0.95),
      p99_frame_ms: percentile(frameGaps, count: windowFrames, p: 0.99),
      max_frame_ms: percentile(frameGaps, count: windowFrames, p: 1.0),
      p95_input_ms: percentile(inputLats, count: windowFrames, p: 0.95),
      p95_cpu_ms: percentile(cpuTimes, count: windowFrames, p: 0.95),
      p95_gpu_ms: percentile(gpuTimes, count: windowFrames, p: 0.95),
      hitch_frames: hitch.hitchFrames,
      gpu_error_count: gpuErr.count,
      last_gpu_error: gpuErr.lastError,
      top_hitches: top
    )
    guard
      let url = URL(string: "\(CanvasSyncClient.httpBaseString())/api/perf"),
      let body = try? JSONEncoder().encode(payload)
    else { return }

    Task.detached(priority: .utility) {
      var req = URLRequest(url: url)
      req.httpMethod = "POST"
      req.setValue("application/json", forHTTPHeaderField: "Content-Type")
      req.httpBody = body
      req.timeoutInterval = 5
      _ = try? await URLSession.shared.data(for: req)
    }
  }

  private func chronologicalSlice(_ ring: [Float], maxCount: Int) -> [Float] {
    let n = min(count, maxCount)
    var out = [Float]()
    out.reserveCapacity(n)
    let start = (cursor - n + Self.ringCapacity) % Self.ringCapacity
    for i in 0..<n {
      out.append(ring[(start + i) % Self.ringCapacity])
    }
    return out
  }

  private func percentile(_ ring: [Float], count n: Int, p: Double) -> Double {
    guard n > 0 else { return 0 }
    var vals = [Double]()
    vals.reserveCapacity(n)
    let start = (cursor - n + Self.ringCapacity) % Self.ringCapacity
    for i in 0..<n {
      vals.append(Double(ring[(start + i) % Self.ringCapacity]))
    }
    vals.sort()
    let idx = min(vals.count - 1, Int(floor(Double(vals.count) * p)))
    return (vals[idx] * 100.0).rounded() / 100.0
  }

  private func computeHitchMetrics(
    _ samples: [Float],
    budgetMs: Double
  ) -> (activeMs: Double, hitchMsPerSec: Double, worst1sMsPerSec: Double, hitchFrames: Int) {
    var activeMs = 0.0
    var totalOverrun = 0.0
    var hitchFrames = 0
    var winDur = 0.0
    var winOverrun = 0.0
    var worst1s = 0.0
    var left = 0
    let threshold = budgetMs + Self.hitchToleranceMs

    for right in 0..<samples.count {
      let g = Double(samples[right])
      guard g > 0 else { continue }
      let overrun = g > threshold ? (g - budgetMs) : 0
      activeMs += g
      totalOverrun += overrun
      if overrun > 0 { hitchFrames += 1 }

      winDur += g
      winOverrun += overrun
      while winDur > 1000.0 && left < right {
        let lg = Double(samples[left])
        let lo = lg > threshold ? (lg - budgetMs) : 0
        winDur -= lg
        winOverrun -= lo
        left += 1
      }
      let rate = winOverrun / max(winDur / 1000.0, 1.0)
      if rate > worst1s { worst1s = rate }
    }

    let hitchRate = activeMs > 0 ? totalOverrun / (activeMs / 1000.0) : 0
    return (
      (activeMs * 10.0).rounded() / 10.0,
      (hitchRate * 100.0).rounded() / 100.0,
      (worst1s * 100.0).rounded() / 100.0,
      hitchFrames
    )
  }
}
