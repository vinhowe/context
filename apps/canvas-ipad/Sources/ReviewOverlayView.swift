import GameController
import PhotosUI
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

  var body: some View {
    FloatingBar {
      Button {
        review.startRegionCapture()
      } label: {
        HStack(spacing: 5) {
          Image(systemName: "viewfinder")
            .font(.body.weight(.medium))
          if !compact {
            Text("Capture")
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
        review.pendingAttachmentExt = "png"
        review.pendingScreenshot = review.captureKeyWindowPNG()
        review.autoAttachPendingShot = true
        review.isSheetOpen = true
      } label: {
        HStack(spacing: 5) {
          Image(systemName: "bubble.left.and.exclamationmark.bubble.right")
            .font(.body.weight(.medium))
          if review.ipadOpenCount > 0 {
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
  @State private var title: String = ""
  @State private var intent: FeedbackIntent = .change
  @State private var later: Bool = false
  @State private var createMore: Bool = false
  @State private var queuedCount: Int = 0
  @State private var attachScreenshot: Bool = false
  @State private var customImageData: Data?
  @State private var customImageExt: String = "png"
  @State private var pickedPhoto: PhotosPickerItem?
  @State private var filterToIpadOnly: Bool = true
  @State private var hasSubmitted: Bool = false
  @FocusState private var isTitleFocused: Bool

  private var activeImageData: Data? {
    customImageData ?? (attachScreenshot ? review.pendingScreenshot : nil)
  }

  private var activeAttachmentExt: String {
    if customImageData != nil { return customImageExt }
    return review.pendingAttachmentExt
  }

  private var isActiveVideo: Bool {
    ["mp4", "webm", "mov", "m4v"].contains(activeAttachmentExt.lowercased())
  }

  private var hasDraftTitle: Bool {
    !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
  }

  private var canSubmitIssue: Bool {
    hasDraftTitle || activeImageData != nil
  }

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
      .navigationTitle(tab == .issues && canSubmitIssue ? "New Issue" : "Context Review")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          if tab == .issues && canSubmitIssue {
            Button("Cancel", role: .cancel) {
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
          if tab == .issues && canSubmitIssue {
            Button(later ? "Park Idea" : "File Issue") {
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
        if tab == .issues && canSubmitIssue {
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
    .interactiveDismissDisabled(tab == .issues && hasDraftTitle)
    .presentationDetents([.large])
    .onAppear {
      hasSubmitted = false
      queuedCount = 0
      if review.autoAttachPendingShot && review.pendingScreenshot != nil {
        attachScreenshot = true
        review.autoAttachPendingShot = false
      }
      if tab == .issues && GCKeyboard.coalesced != nil {
        isTitleFocused = true
      }
    }
    .onChange(of: pickedPhoto) { _, item in
      guard let item else { return }
      Task {
        if let data = try? await item.loadTransferable(type: Data.self) {
          customImageData = data
          customImageExt = "jpg"
          attachScreenshot = false
        }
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
      Section("New Issue or Idea") {
        TextField("Describe a bug or future idea...", text: $title, axis: .vertical)
          .lineLimit(2...5)
          .focused($isTitleFocused)
          .onKeyPress(phases: .down) { press in
            guard isSubmitIssueKeyPress(press), canSubmitIssue else { return .ignored }
            submitIssue(keepOpen: press.modifiers.contains(.shift))
            return .handled
          }

        ScrollView(.horizontal, showsIndicators: false) {
          HStack(spacing: 6) {
            ForEach(FeedbackIntent.allCases, id: \.self) { item in
              Button {
                intent = item
              } label: {
                Text(item.label)
                  .font(.system(size: 13, weight: intent == item ? .semibold : .regular))
                  .padding(.horizontal, 10)
                  .padding(.vertical, 6)
                  .background(
                    intent == item ? Color.primary : Color.primary.opacity(0.08),
                    in: RoundedRectangle(cornerRadius: 6, style: .continuous)
                  )
                  .foregroundStyle(intent == item ? Color(uiColor: .systemBackground) : Color.primary)
              }
              .buttonStyle(.plain)
            }
          }
        }

        Toggle("Create more", isOn: $createMore)
          .font(.system(size: 14))

        Toggle("Park for later (excluded from agent ready queue)", isOn: $later)
          .font(.system(size: 14))

        if GCKeyboard.coalesced != nil || queuedCount > 0 {
          HStack(spacing: 12) {
            if GCKeyboard.coalesced != nil {
              Text("⌘↵ File")
              Text("⌘⇧↵ File and create another")
            }
            Spacer()
            if queuedCount > 0 {
              Text("Queued \(queuedCount)")
                .fontWeight(.medium)
                .foregroundStyle(.primary)
            }
          }
          .font(.caption)
          .foregroundStyle(.secondary)
        }

        HStack(spacing: 10) {
          if review.pendingScreenshot != nil {
            let pendingIsVideo = review.pendingAttachmentExt.lowercased() == "mp4"
            Button {
              customImageData = nil
              attachScreenshot.toggle()
            } label: {
              Label(
                attachScreenshot
                  ? (pendingIsVideo ? "Area Video Attached" : "Canvas Shot Attached")
                  : (pendingIsVideo ? "Attach Area Video" : "Attach Canvas Shot"),
                systemImage: attachScreenshot
                  ? "checkmark.circle.fill"
                  : (pendingIsVideo ? "video.fill" : "camera.viewfinder")
              )
              .font(.system(size: 13, weight: .medium))
            }
            .buttonStyle(.bordered)
          }

          Button {
            review.isSheetOpen = false
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) {
              review.startRegionCapture(videoMode: true)
            }
          } label: {
            Label("Video", systemImage: "video")
              .font(.system(size: 13, weight: .medium))
          }
          .buttonStyle(.bordered)

          if UIPasteboard.general.hasImages {
            Button {
              if let img = UIPasteboard.general.image, let png = img.pngData() {
                customImageData = png
                customImageExt = "png"
                attachScreenshot = false
              }
            } label: {
              Label("Paste", systemImage: "doc.on.clipboard")
                .font(.system(size: 13, weight: .medium))
            }
            .buttonStyle(.bordered)
          }

          PhotosPicker(selection: $pickedPhoto, matching: .images) {
            Label("Photo", systemImage: "photo")
              .font(.system(size: 13, weight: .medium))
          }
          .buttonStyle(.bordered)

          if activeImageData != nil {
            Spacer()
            Button(role: .destructive) {
              customImageData = nil
              attachScreenshot = false
              pickedPhoto = nil
            } label: {
              Image(systemName: "xmark.circle.fill")
            }
            .buttonStyle(.plain)
          }
        }

        if let data = activeImageData {
          if isActiveVideo {
            IssueVideoPreviewCard(data: data)
          } else if let uiImg = UIImage(data: data) {
            VStack(alignment: .leading, spacing: 6) {
              Image(uiImage: uiImg)
                .resizable()
                .scaledToFit()
                .frame(maxHeight: 160)
                .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
              Button {
                review.pendingAttachmentExt = "png"
                review.pendingScreenshot = data
                review.isSheetOpen = false
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) {
                  review.isCapturingRegion = true
                }
              } label: {
                Label("Highlight / Crop Region", systemImage: "viewfinder")
                  .font(.subheadline.weight(.medium))
              }
              .buttonStyle(.bordered)
            }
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
                    let hasVideo = issue.attachments.contains { ["mp4", "webm", "mov", "m4v"].contains($0.ext.lowercased()) }
                    Label("\(issue.attachments.count)", systemImage: hasVideo ? "video" : "photo")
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
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) {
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
                      ? .custom("DMSans-Regular", size: 15)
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
      Section("note-hub Endpoint") {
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
        Text("Issues, screenshots, and copy approvals save offline on this iPad first and sync to note-hub on neutron over Tailscale.")
          .font(.system(size: 13))
          .foregroundStyle(.secondary)
      }
    }
  }

  private func submitIssue(keepOpen: Bool = false) {
    let stayOpen = keepOpen || createMore
    guard canSubmitIssue, stayOpen || !hasSubmitted else { return }
    if !stayOpen {
      hasSubmitted = true
    }
    let cleanTitle = title.trimmingCharacters(in: .whitespacesAndNewlines)
    let fallbackTitle = isActiveVideo ? "Visual issue (area video)" : "Visual issue (canvas screenshot)"
    let resolvedTitle = cleanTitle.isEmpty && activeImageData != nil ? fallbackTitle : cleanTitle
    review.createIssue(
      title: resolvedTitle,
      intent: intent,
      later: later,
      imageData: activeImageData,
      imageExt: activeAttachmentExt,
      viewport: viewportSize
    )
    title = ""
    attachScreenshot = false
    customImageData = nil
    pickedPhoto = nil
    if stayOpen {
      queuedCount += 1
      isTitleFocused = true
      DispatchQueue.main.async {
        isTitleFocused = true
      }
    } else {
      later = false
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
