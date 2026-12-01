import SwiftUI

/// Toggleable bottom-left FPS counter + live 64-frame spike sparkline HUD.
/// Defaults ON in Debug builds and OFF in Release; persisted in `@AppStorage("canvas.showPerfHud")`.
struct PerfHudPillView: View {
  let bridge: CanvasEngineBridge

  #if DEBUG
    private static let defaultVisible = true
  #else
    private static let defaultVisible = false
  #endif

  @AppStorage("canvas.showPerfHud") private var isExpanded: Bool = PerfHudPillView.defaultVisible

  private let graphWidth: CGFloat = 96
  private let graphHeight: CGFloat = 22
  private let graphBars = 64
  private let graphCeilMs: Double = 40.0

  var body: some View {
    ZStack {
      // Hidden keyboard-shortcut trigger so Option+Shift+P works even when collapsed in Release.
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

        peakReadout
          .frame(minWidth: 44, alignment: .trailing)

        Button {
          isExpanded = false
        } label: {
          Image(systemName: "xmark")
            .font(.system(size: 10, weight: .semibold))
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

  private var collapsedPill: some View {
    FloatingBar {
      Button {
        isExpanded = true
      } label: {
        Image(systemName: "gauge.with.dots.needle.67percent")
          .font(.system(size: 14, weight: .medium))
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
    let peak = bridge.peakFrameMs
    let stutters = bridge.stutterCount
    return HStack(spacing: 2) {
      Text(peak > 0 ? String(format: "%.0fms", peak) : "—")
      if stutters > 0 {
        Text("(\(stutters)!)")
          .font(.caption2.weight(.semibold).monospacedDigit())
      }
    }
    .foregroundStyle(stutters > 0 ? Color.red : Color.secondary)
  }

  private var sparkline: some View {
    let samples = bridge.frameGapsMs
    let slots = graphBars
    let ceilMs = graphCeilMs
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
        let color: Color = ms > 16.7 ? .red : (ms > 10.0 ? .orange : .green)
        context.fill(Path(rect), with: .color(color))
      }
    }
  }
}
