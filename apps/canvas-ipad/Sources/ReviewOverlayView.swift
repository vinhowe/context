import GameController
import SwiftUI
import UIKit

func isSubmitIssueKeyPress(_ press: KeyPress) -> Bool {
  let isReturn = press.key == .return || press.characters == "\r" || press.characters == "\n"
  let hasSubmitMod = press.modifiers.contains(.command) || press.modifiers.contains(.control)
  return isReturn && hasSubmitMod
}

/// Compact bottom-right trigger for region/video issue capture, offline issue composer, and build identity chip.
struct ReviewFloatingTrigger: View {
  @Environment(ReviewStore.self) private var review
  let viewportSize: CGSize
  var compact: Bool = false

  private let draftGold = Color(red: 251.0 / 255.0, green: 191.0 / 255.0, blue: 36.0 / 255.0)

  var body: some View {
    FloatingBar {
      Button {
        review.startRegionCapture()
      } label: {
        HStack(spacing: 5) {
          ContextIcon(.scan, size: 16)
          if !compact {
            Text(review.hasDraftContent && !review.isSheetOpen ? "Add Shot" : "Capture")
              .font(.subheadline.weight(.medium))
          }
        }
      }
      .buttonStyle(
        ConcentricBarButtonStyle(
          active: review.isCapturingRegion,
          horizontalPadding: compact ? 0 : 12,
          minWidth: 36
        )
      )
      .accessibilityLabel("Tap or drag to capture issue region")

      Divider().frame(height: 18)

      Button {
        review.openIssueSheet()
      } label: {
        HStack(spacing: 5) {
          ContextIcon(.messageQuestion, size: 16)
          if review.hasDraftContent && !review.isSheetOpen {
            Circle()
              .fill(draftGold)
              .frame(width: 6, height: 6)
          } else if review.pendingOutboxCount > 0 {
            Text("\(review.pendingOutboxCount)")
              .font(.footnote.weight(.semibold).monospacedDigit())
          }
        }
      }
      .buttonStyle(ConcentricBarButtonStyle(active: review.isSheetOpen))
      .accessibilityLabel("Open Issues and Feedback")

      BuildChipButton(compact: compact)
    }
    .sheet(isPresented: Bindable(review).isSheetOpen) {
      ReviewDrawerSheet(viewportSize: viewportSize)
        .environment(review)
    }
  }
}

private struct ReviewDrawerSheet: View {
  @Environment(ReviewStore.self) private var review
  @Environment(\.dismiss) private var dismiss

  let viewportSize: CGSize

  @State private var hasSubmitted: Bool = false
  @FocusState private var isTitleFocused: Bool

  var body: some View {
    NavigationStack {
      List {
        composerSection
        syncSection
      }
      .navigationTitle("New Issue")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          if review.canSubmitDraft {
            Button {
              dismiss()
            } label: {
              CopyText(id: "dev.copy_review.close", fallback: "Close")
            }
          } else {
            Button {
              Task { await review.sync() }
            } label: {
              ContextIconLabel(review.syncState.label, icon: syncIcon, size: 15)
                .font(.subheadline.weight(.medium))
            }
          }
        }
        ToolbarItem(placement: .confirmationAction) {
          if review.canSubmitDraft {
            Button(review.draftLater ? "Park Idea" : "File Issue") {
              submitIssue()
            }
            .fontWeight(.semibold)
            .buttonStyle(.borderedProminent)
            .keyboardShortcut(.return, modifiers: .command)
          } else {
            Button {
              dismiss()
            } label: {
              CopyText(id: "dev.copy_review.close", fallback: "Close")
            }
          }
        }
      }
      .background {
        if review.canSubmitDraft {
          Group {
            Button("") {
              submitIssue()
            }
            .keyboardShortcut(.return, modifiers: .control)

            Button("") {
              submitIssue(keepOpen: true)
            }
            .keyboardShortcut(.return, modifiers: [.command, .shift])

            Button("") {
              submitIssue(keepOpen: true)
            }
            .keyboardShortcut(.return, modifiers: [.control, .shift])
          }
          .opacity(0)
          .frame(width: 0, height: 0)
          .accessibilityHidden(true)
        }
      }
    }
    .interactiveDismissDisabled(review.hasDraftContent)
    .presentationDetents([.large])
    .onAppear {
      hasSubmitted = false
      if GCKeyboard.coalesced != nil {
        isTitleFocused = true
      }
    }
  }

  private var syncIcon: ContextIconName {
    switch review.syncState {
    case .idle: .cloud
    case .syncing: .refresh
    case .offline: .cloudOff
    }
  }

  private var composerSection: some View {
    Section {
      TextField(
        review.entry(id: "dev.review.describe_placeholder")?.template ?? "Describe a bug or future idea...",
        text: Bindable(review).draftTitle,
        axis: .vertical
      )
        .lineLimit(2...5)
        .focused($isTitleFocused)
        .onKeyPress(phases: .down) { press in
          guard isSubmitIssueKeyPress(press), review.canSubmitDraft else { return .ignored }
          submitIssue(keepOpen: press.modifiers.contains(.shift))
          return .handled
        }

      ScrollView(.horizontal, showsIndicators: false) {
        HStack(spacing: 6) {
          ForEach(FeedbackIntent.allCases, id: \.self) { item in
            Button {
              review.draftIntent = item
            } label: {
              Text(item.label)
                .font(.system(size: 13, weight: review.draftIntent == item ? .semibold : .regular))
                .padding(.horizontal, 10)
                .padding(.vertical, 6)
                .background(
                  review.draftIntent == item ? Color.primary : Color.primary.opacity(0.08),
                  in: RoundedRectangle(cornerRadius: 6, style: .continuous)
                )
                .foregroundStyle(review.draftIntent == item ? Color(uiColor: .systemBackground) : Color.primary)
            }
            .buttonStyle(.plain)
          }
        }
      }

      ReviewAttachmentsSection(isTitleFocused: isTitleFocused)

      Toggle("Create more", isOn: Bindable(review).draftCreateMore)
        .font(.system(size: 14))

      Toggle("Park for later (excluded from agent ready queue)", isOn: Bindable(review).draftLater)
        .font(.system(size: 14))

      if GCKeyboard.coalesced != nil || review.draftQueuedCount > 0 {
        HStack(spacing: 12) {
          if GCKeyboard.coalesced != nil {
            CopyText(id: "dev.review.shortcut_file", fallback: "⌘↵ File", textStyle: .caption)
            CopyText(
              id: "dev.review.shortcut_file_another",
              fallback: "⌘⇧↵ File and create another",
              textStyle: .caption
            )
          }
          Spacer()
          if review.draftQueuedCount > 0 {
            Text("Queued \(review.draftQueuedCount)")
              .fontWeight(.medium)
              .foregroundStyle(.primary)
          }
        }
        .font(.caption)
        .foregroundStyle(.secondary)
      }
    } header: {
      HStack(spacing: 10) {
        CopyText(id: "dev.review.section_heading", fallback: "New Issue or Idea", textStyle: .caption)
        Spacer()
        if !review.pendingAttachments.isEmpty {
          Text("\(review.pendingAttachments.count) attached")
            .font(.caption.weight(.semibold).monospacedDigit())
            .foregroundStyle(.primary)
            .textCase(nil)
        }
        if review.hasDraftContent {
          Button(role: .destructive) {
            review.resetDraft()
          } label: {
            CopyText(id: "dev.shot.clear", fallback: "Clear", textStyle: .caption)
          }
          .font(.caption.weight(.medium))
          .textCase(nil)
        }
      }
    }
  }

  private var syncSection: some View {
    Section("context-hub Endpoint") {
      TextField(
        review.entry(id: "dev.review.hub_url_placeholder")?.template ?? "https://hub.tailnet.ts.net:9430",
        text: Bindable(review).hubURL
      )
        .textInputAutocapitalization(.never)
        .autocorrectionDisabled()
        .font(.system(size: 14).monospaced())
      HStack {
        CopyText(id: "dev.review.status", fallback: "Status")
        Spacer()
        Text(review.syncState.label)
          .foregroundStyle(.secondary)
      }
      if review.pendingOutboxCount > 0 {
        Text("Queued \(review.pendingOutboxCount)")
          .foregroundStyle(.secondary)
      }
      if let at = review.lastSyncAt {
        HStack {
          CopyText(id: "dev.review.last_synced", fallback: "Last synced")
          Spacer()
          Text(at, style: .time)
            .foregroundStyle(.secondary)
        }
      }
      Button {
        Task { await review.sync() }
      } label: {
        CopyText(id: "dev.review.sync_now", fallback: "Sync Now")
      }
    }
  }

  private func submitIssue(keepOpen: Bool = false) {
    let stayOpen = keepOpen || review.draftCreateMore
    guard review.canSubmitDraft, stayOpen || !hasSubmitted else { return }
    if !stayOpen {
      hasSubmitted = true
    }
    review.submitDraft(viewport: viewportSize, keepOpen: stayOpen)
    if stayOpen {
      isTitleFocused = true
      Task { @MainActor in
        isTitleFocused = true
      }
    } else {
      dismiss()
    }
  }
}
