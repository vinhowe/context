import SwiftUI

/// Toggleable top-right FPS counter + live 64-frame spike sparkline HUD with Commit/GPU/Input popover.
/// Defaults ON in Debug builds and OFF in Release; persisted in `@AppStorage("canvas.showPerfHud")`.
struct PerfHudPillView: View {
  let bridge: CanvasEngineBridge
  var session: BoardSessionController? = nil

  #if DEBUG
    private static let defaultVisible = true
  #else
    private static let defaultVisible = false
  #endif

  @AppStorage("canvas.showPerfHud") private var isExpanded: Bool = PerfHudPillView.defaultVisible
  @State private var showHitchDetails: Bool = false

  private let graphWidth: CGFloat = 96
  private let graphHeight: CGFloat = 22
  private let graphBars = 64
  private let graphCeilMs: Double = 40.0

  var body: some View {
    ZStack {
      Button(action: toggleExpanded) {
        EmptyView()
      }
      .keyboardShortcut("p", modifiers: [.option, .shift])
      .opacity(0)
      .frame(width: 0, height: 0)
      .accessibilityHidden(true)

      if isExpanded {
        expandedPill
      } else {
        #if DEBUG
          collapsedPill
        #endif
      }
    }
    .onAppear {
      bridge.isPerfHudActive = isExpanded
    }
    .onChange(of: isExpanded) { _, active in
      bridge.isPerfHudActive = active
      if !active { showHitchDetails = false }
    }
  }

  private func toggleExpanded() {
    isExpanded.toggle()
  }

  private var expandedPill: some View {
    FloatingBar {
      HStack(spacing: 8) {
        Text(bridge.isIdle ? "idle" : "\(bridge.fps) fps")
          .foregroundStyle(bridge.isIdle ? .secondary : .primary)
          .frame(minWidth: 46, alignment: .leading)

        sparkline
          .frame(width: graphWidth, height: graphHeight)
          .background(Color.primary.opacity(0.06), in: RoundedRectangle(cornerRadius: 4, style: .continuous))
          .clipShape(RoundedRectangle(cornerRadius: 4, style: .continuous))
          .contentShape(Rectangle())
          .onTapGesture {
            bridge.resetPerfMetrics()
          }
          .accessibilityLabel("Frame time spike graph")
          .accessibilityHint("Tap to clear spike history")

        Button {
          showHitchDetails.toggle()
        } label: {
          peakReadout
            .lineLimit(1)
            .minimumScaleFactor(0.85)
            .frame(width: 78, alignment: .trailing)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .popover(isPresented: $showHitchDetails, arrowEdge: .top) {
          hitchPopover
        }
        .accessibilityLabel("Inspect slow-frame breakdown")

        Button {
          isExpanded = false
        } label: {
          ContextIcon(.x, size: 11, strokeWidth: 2.25)
            .foregroundStyle(.secondary)
            .frame(width: 22, height: 22)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Hide FPS graph")
      }
      .font(.footnote.weight(.medium).monospacedDigit())
      .padding(.leading, 10)
      .padding(.trailing, 6)
      .frame(height: 36)
    }
    .accessibilityIdentifier("debug-perf-pill")
  }

  private var hitchPopover: some View {
    let hud = bridge.perfHud
    return VStack(alignment: .leading, spacing: 8) {
      HStack(spacing: 8) {
        Text("\(hud.refreshHz)Hz")
        Text("\(String(format: "%.1f", hud.hitchMsPerSec)) ms/s")
        Spacer()
      }
      .font(.footnote.weight(.semibold).monospacedDigit())

      Text(
        String(
          format: "1s peak %.0fms/s, in P95 %.1fms, GPU %.1fms",
          hud.worst1sHitchMsPerSec,
          hud.p95InputMs,
          hud.lastGpuMs
        )
      )
      .font(.caption2.monospacedDigit())
      .foregroundStyle(.secondary)

      Divider()

      HStack(spacing: 8) {
        #if DEBUG
          if let session {
            stressPresetButton(
              preset: .standard,
              label: session.activeStressPreset == .standard ? "Reset 1x" : "Stress 1x",
              activePreset: session.activeStressPreset,
              onOpen: { session.openStressPreset($0) }
            )
            stressPresetButton(
              preset: .mega,
              label: session.activeStressPreset == .mega ? "Reset 10x" : "Mega 10x",
              activePreset: session.activeStressPreset,
              onOpen: { session.openStressPreset($0) }
            )
          }
        #endif
        Spacer()
        Button {
          bridge.resetPerfMetrics()
        } label: {
          CopyText(id: "perf.clear", fallback: "Clear", textStyle: .caption)
        }
        .font(.caption)
        .foregroundStyle(.secondary)
        .accessibilityIdentifier("perf-clear-btn")
      }

      Divider()

      if hud.recentHitches.isEmpty {
        Text("No hitches over \(String(format: "%.1f", hud.budgetMs))ms budget.")
          .font(.caption)
          .foregroundStyle(.secondary)
      } else {
        ScrollView {
          VStack(alignment: .leading, spacing: 6) {
            ForEach(hud.recentHitches) { h in
              VStack(alignment: .leading, spacing: 2) {
                HStack {
                  Text(h.gesture)
                    .font(.caption.weight(.medium))
                  Spacer()
                  Text(String(format: "%.1fms", h.gap_ms))
                    .font(.caption.weight(.semibold).monospacedDigit())
                    .foregroundStyle(.red)
                }
                Text(
                  String(
                    format: "in %.1f, cpu %.1f, rust %.1f, gpu %.1f, z%.1f",
                    h.input_ms, h.cpu_ms, h.wasm_ms, h.gpu_ms, h.zoom
                  )
                )
                .font(.caption2.monospacedDigit())
                .foregroundStyle(.secondary)
              }
              .padding(.horizontal, 6)
              .padding(.vertical, 4)
              .background(Color.primary.opacity(0.05), in: RoundedRectangle(cornerRadius: 6, style: .continuous))
            }
          }
        }
        .frame(maxHeight: 240)
      }
    }
    .padding(12)
    .frame(width: 280)
  }

  private func stressPresetButton(
    preset: DevStressPreset,
    label: String,
    activePreset: DevStressPreset?,
    onOpen: @escaping (DevStressPreset) -> Void
  ) -> some View {
    let isActive = activePreset == preset
    return Button {
      onOpen(preset)
      bridge.resetPerfMetrics()
    } label: {
      Text(label)
        .font(.caption.weight(isActive ? .semibold : .medium))
        .padding(.horizontal, 6)
        .padding(.vertical, 3)
        .background(
          isActive ? Color.accentColor.opacity(0.15) : Color.clear,
          in: RoundedRectangle(cornerRadius: 5, style: .continuous)
        )
    }
    .buttonStyle(.plain)
    .foregroundStyle(Color.accentColor)
    .accessibilityIdentifier("perf-stress-btn-\(preset.rawValue)")
  }

  private var collapsedPill: some View {
    FloatingBar {
      Button {
        isExpanded = true
      } label: {
        ContextIcon(.gauge, size: 15)
          .foregroundStyle(.secondary)
          .frame(width: 34, height: 34)
          .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityLabel("Show FPS graph")
    }
    .accessibilityIdentifier("debug-perf-pill-collapsed")
  }

  private var peakReadout: some View {
    let hud = bridge.perfHud
    let hitchRate = hud.hitchMsPerSec
    let peak = hud.peakFrameMs
    let stutters = hud.stutterCount
    return HStack(spacing: 2) {
      if hitchRate > 0 {
        Text(String(format: "%.0fms/s", hitchRate))
      } else {
        Text(peak > 0 ? String(format: "%.0fms", peak) : "-")
      }
      if stutters > 0 {
        Text("(\(stutters)!)")
          .font(.caption2.weight(.semibold).monospacedDigit())
      }
    }
    .foregroundStyle((hitchRate > 10 || stutters > 0) ? Color.red : Color.secondary)
  }

  private var sparkline: some View {
    let hud = bridge.perfHud
    let samples = hud.samples
    let slots = graphBars
    let ceilMs = graphCeilMs
    let budget = hud.budgetMs
    let redAt = budget <= 9.5 ? 14.0 : 16.7
    let warnAt = budget <= 9.5 ? (budget + 1.5) : 10.0
    return Canvas { context, size in
      let y16 = size.height - CGFloat(16.67 / ceilMs) * size.height
      let y8 = size.height - CGFloat(8.33 / ceilMs) * size.height

      var line16 = Path()
      line16.move(to: CGPoint(x: 0, y: y16))
      line16.addLine(to: CGPoint(x: size.width, y: y16))
      context.stroke(
        line16,
        with: .color(Color.red.opacity(0.35)),
        style: StrokeStyle(lineWidth: 0.75, dash: [2, 2])
      )

      var line8 = Path()
      line8.move(to: CGPoint(x: 0, y: y8))
      line8.addLine(to: CGPoint(x: size.width, y: y8))
      context.stroke(
        line8,
        with: .color(Color.secondary.opacity(0.22)),
        style: StrokeStyle(lineWidth: 0.75, dash: [2, 2])
      )

      let step = size.width / CGFloat(slots)
      let barW = max(1.0, step - 0.5)
      let count = min(samples.count, slots)
      let startSlot = slots - count
      let offset = samples.count - count

      for i in 0..<count {
        let ms = Double(samples[offset + i])
        let h = max(1.5, min(size.height, CGFloat(ms / ceilMs) * size.height))
        let x = CGFloat(startSlot + i) * step
        let rect = CGRect(x: x, y: size.height - h, width: barW, height: h)
        let color: Color = ms > redAt ? .red : (ms > warnAt ? .orange : .green)
        context.fill(Path(rect), with: .color(color))
      }
    }
  }
}
