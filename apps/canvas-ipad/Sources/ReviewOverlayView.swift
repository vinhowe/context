import GameController
import SwiftUI
import UIKit

private func isSubmitIssueKeyPress(_ press: KeyPress) -> Bool {
  let isReturn = press.key == .return || press.characters == "\r" || press.characters == "\n"
  let hasSubmitMod = press.modifiers.contains(.command) || press.modifiers.contains(.control)
  return isReturn && hasSubmitMod
}

/// Compact bottom-right trigger for Copy Review Mode & the offline-first Issues / Feedback drawer.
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
          Image(systemName: "viewfinder")
            .font(.body.weight(.medium))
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
        review.reviewMode.toggle()
      } label: {
        HStack(spacing: 5) {
          Image(systemName: review.reviewMode ? "checkmark.circle.fill" : "textformat.abc.dottedunderline")
            .font(.body.weight(.medium))
          if review.reviewMode {
            Text("Review")
              .font(.subheadline.weight(.semibold))
          }
        }
      }
      .buttonStyle(ConcentricBarButtonStyle(active: review.reviewMode))
      .accessibilityLabel("Toggle Copy Review Mode")

      Divider().frame(height: 18)

      Button {
        review.openIssueSheet()
      } label: {
        HStack(spacing: 5) {
          Image(systemName: "bubble.left.and.exclamationmark.bubble.right")
            .font(.body.weight(.medium))
          if review.hasDraftContent && !review.isSheetOpen {
            Circle()
              .fill(draftGold)
              .frame(width: 6, height: 6)
          } else if review.ipadOpenCount > 0 {
            Text("\(review.ipadOpenCount)")
              .font(.footnote.weight(.semibold).monospacedDigit())
          }
        }
      }
      .buttonStyle(ConcentricBarButtonStyle(active: review.isSheetOpen))
      .accessibilityLabel("Open Issues and Feedback")
    }
    .sheet(isPresented: Bindable(review).isSheetOpen) {
      ReviewDrawerSheet(viewportSize: viewportSize)
        .environment(review)
    }
    .sheet(
      isPresented: Binding(
        get: { review.selectedCopyId != nil },
        set: { if !$0 { review.selectedCopyId = nil } }
      )
    ) {
      if let copyId = review.selectedCopyId {
        CopyReviewSheet(copyId: copyId, viewportSize: viewportSize)
          .environment(review)
      }
    }
  }
}

private enum DrawerTab: String, CaseIterable {
  case issues = "Issues"
  case copy = "Copy"
  case sync = "Sync"
}

private struct ReviewDrawerSheet: View {
  @Environment(ReviewStore.self) private var review
  @Environment(\.dismiss) private var dismiss

  let viewportSize: CGSize

  @State private var tab: DrawerTab = .issues
  @State private var filterToIpadOnly: Bool = true
  @State private var hasSubmitted: Bool = false
  @FocusState private var isTitleFocused: Bool

  private var visibleIssues: [ProjectedIssue] {
    review.openIssues.filter { !filterToIpadOnly || $0.app == "canvas-ipad" }
  }

  var body: some View {
    NavigationStack {
      VStack(spacing: 0) {
        Picker("Section", selection: $tab) {
          ForEach(DrawerTab.allCases, id: \.self) { t in
            Text(t.rawValue).tag(t)
          }
        }
        .pickerStyle(.segmented)
        .padding(.horizontal, 16)
        .padding(.vertical, 10)

        Divider()

        switch tab {
        case .issues:
          issuesTab
        case .copy:
          copyTab
        case .sync:
          syncTab
        }
      }
      .navigationTitle(tab == .issues && review.canSubmitDraft ? "New Issue" : "Context Review")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          if tab == .issues && review.canSubmitDraft {
            Button("Close") {
              dismiss()
            }
          } else {
            Button {
              Task { await review.sync() }
            } label: {
              Label(review.syncState.label, systemImage: syncIcon)
                .font(.subheadline.weight(.medium))
            }
          }
        }
        ToolbarItem(placement: .confirmationAction) {
          if tab == .issues && review.canSubmitDraft {
            Button(review.draftLater ? "Park Idea" : "File Issue") {
              submitIssue()
            }
            .fontWeight(.semibold)
            .buttonStyle(.borderedProminent)
            .keyboardShortcut(.return, modifiers: .command)
          } else {
            Button("Close") {
              dismiss()
            }
          }
        }
      }
      .background {
        if tab == .issues && review.canSubmitDraft {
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
    .interactiveDismissDisabled(tab == .issues && review.hasDraftContent)
    .presentationDetents([.large])
    .onAppear {
      hasSubmitted = false
      if tab == .issues && GCKeyboard.coalesced != nil {
        isTitleFocused = true
      }
    }
  }

  private var syncIcon: String {
    switch review.syncState {
    case .idle: "checkmark.icloud"
    case .syncing: "arrow.triangle.2.circlepath.icloud"
    case .offline: "icloud.slash"
    case .error: "exclamationmark.icloud"
    }
  }

  private var issuesTab: some View {
    List {
      Section {
        TextField("Describe a bug or future idea...", text: Bindable(review).draftTitle, axis: .vertical)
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
              Text("⌘↵ File")
              Text("⌘⇧↵ File and create another")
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
          Text("New Issue or Idea")
          Spacer()
          if !review.pendingAttachments.isEmpty {
            Text("\(review.pendingAttachments.count) attached")
              .font(.caption.weight(.semibold).monospacedDigit())
              .foregroundStyle(.primary)
              .textCase(nil)
          }
          if review.hasDraftContent {
            Button("Clear", role: .destructive) {
              review.resetDraft()
            }
            .font(.caption.weight(.medium))
            .textCase(nil)
          }
        }
      }

      Section {
        Toggle("Only canvas-ipad issues", isOn: $filterToIpadOnly)
          .font(.system(size: 13))

        if visibleIssues.isEmpty {
          Text("No active issues.")
            .foregroundStyle(.secondary)
            .font(.system(size: 14))
        } else {
          ForEach(visibleIssues) { issue in
            HStack(alignment: .top, spacing: 10) {
              VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 6) {
                  Text(issue.status.rawValue.uppercased())
                    .font(.system(size: 10, weight: .semibold).monospaced())
                    .padding(.horizontal, 6)
                    .padding(.vertical, 2)
                    .background(Color.primary.opacity(0.08), in: RoundedRectangle(cornerRadius: 4))
                  if let app = issue.app {
                    Text(app)
                      .font(.system(size: 11))
                      .foregroundStyle(.secondary)
                  }
                  if !issue.attachments.isEmpty {
                    let hasVideo = issue.attachments.contains { ReviewAttachmentFormatting.isVideoExt($0.ext) }
                    Label("\(issue.attachments.count) attached", systemImage: hasVideo ? "video" : "photo")
                      .font(.system(size: 11))
                      .foregroundStyle(.secondary)
                  }
                }
                Text(issue.title)
                  .font(.system(size: 14))
                if let note = issue.reopenNote {
                  Text("Reopened: \(note)")
                    .font(.system(size: 12))
                    .foregroundStyle(.orange)
                }
              }
              Spacer()
              Button(role: .destructive) {
                review.dismissIssue(id: issue.id)
              } label: {
                Image(systemName: "xmark")
                  .font(.system(size: 12, weight: .semibold))
                  .foregroundStyle(.secondary)
              }
              .buttonStyle(.plain)
            }
            .padding(.vertical, 2)
          }
        }
      } header: {
        Text("Queue (\(visibleIssues.count))")
      }
    }
  }

  private var copyTab: some View {
    List {
      Section {
        Toggle("Inline Copy Review Mode (tap UI labels to edit)", isOn: Bindable(review).reviewMode)
      }
      Section("Canvas Copy Catalog (\(review.canvasCopyIds.count))") {
        ForEach(review.canvasCopyIds, id: \.self) { id in
          let entry = review.entry(id: id)
          Button {
            review.isSheetOpen = false
            Task { @MainActor in
              try? await Task.sleep(for: .milliseconds(150))
              review.selectedCopyId = id
            }
          } label: {
            HStack {
              VStack(alignment: .leading, spacing: 3) {
                Text(id)
                  .font(.system(size: 11).monospaced())
                  .foregroundStyle(.secondary)
                Text(entry?.template ?? id)
                  .font(
                    (entry?.status ?? .draft) == .approved
                      ? .custom("DMSans9pt-Regular", size: 15)
                      : .custom("ComicRelief-Regular", size: 14)
                  )
                  .foregroundStyle(.primary)
              }
              Spacer()
              Text((entry?.status ?? .draft).rawValue)
                .font(.system(size: 11, weight: .medium))
                .foregroundStyle((entry?.status ?? .draft) == .approved ? .green : .orange)
            }
          }
          .buttonStyle(.plain)
        }
      }
    }
  }

  private var syncTab: some View {
    Form {
      Section("context-hub Endpoint") {
        TextField("https://neutron.tailnet.ts.net:9430", text: Bindable(review).hubURL)
          .textInputAutocapitalization(.never)
          .autocorrectionDisabled()
          .font(.system(size: 14).monospaced())
        HStack {
          Text("Status")
          Spacer()
          Text(review.syncState.label)
            .foregroundStyle(.secondary)
        }
        if let at = review.lastSyncAt {
          HStack {
            Text("Last synced")
            Spacer()
            Text(at, style: .time)
              .foregroundStyle(.secondary)
          }
        }
        Button("Sync Now") {
          Task { await review.sync() }
        }
      }
      Section("How it works") {
        Text("Issues, screenshots, and copy approvals save offline on this iPad first and sync to context-hub on neutron over Tailscale.")
          .font(.system(size: 13))
          .foregroundStyle(.secondary)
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

private struct CopyReviewSheet: View {
  @Environment(ReviewStore.self) private var review
  @Environment(\.dismiss) private var dismiss

  let copyId: String
  let viewportSize: CGSize

  @State private var draftTemplate: String = ""
  @State private var issueNote: String = ""
  @State private var hasPinnedIssue: Bool = false

  private var canPinIssue: Bool {
    !issueNote.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
  }

  var body: some View {
    NavigationStack {
      Form {
        Section("Copy Provenance") {
          Text("copy:\(copyId)")
            .font(.system(size: 12).monospaced())
            .foregroundStyle(.secondary)
          TextField("Label text", text: $draftTemplate)
          HStack(spacing: 10) {
            Button("Save Draft") {
              review.saveCopy(id: copyId, status: .draft, template: draftTemplate)
              dismiss()
            }
            .buttonStyle(.bordered)

            Button("Approve Copy") {
              review.saveCopy(id: copyId, status: .approved, template: draftTemplate)
              dismiss()
            }
            .buttonStyle(.borderedProminent)
            .tint(.green)
          }
        }

        Section("Pin Issue on This Control") {
          TextField("Optional bug or change note...", text: $issueNote, axis: .vertical)
            .lineLimit(2...4)
            .onKeyPress(phases: .down) { press in
              guard isSubmitIssueKeyPress(press), canPinIssue else { return .ignored }
              pinIssue()
              return .handled
            }
          Button("Pin Issue") {
            pinIssue()
          }
          .disabled(!canPinIssue)
          .keyboardShortcut(.return, modifiers: .command)
        }
      }
      .background {
        if canPinIssue {
          Button("") {
            pinIssue()
          }
          .keyboardShortcut(.return, modifiers: .control)
          .opacity(0)
          .frame(width: 0, height: 0)
          .accessibilityHidden(true)
        }
      }
      .navigationTitle("Review Copy")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .topBarTrailing) {
          Button("Close") { dismiss() }
        }
      }
      .onAppear {
        hasPinnedIssue = false
        draftTemplate = review.entry(id: copyId)?.template ?? copyId
      }
    }
    .presentationDetents([.medium])
  }

  private func pinIssue() {
    guard canPinIssue, !hasPinnedIssue else { return }
    hasPinnedIssue = true
    review.createIssue(
      title: issueNote,
      intent: .change,
      later: false,
      copyId: copyId,
      viewport: viewportSize
    )
    dismiss()
  }
}
