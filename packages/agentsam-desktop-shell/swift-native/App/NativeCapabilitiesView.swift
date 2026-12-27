import AgentSamAppleCore
import SwiftUI
import UniformTypeIdentifiers
import AppIntents
#if os(macOS)
import AppKit
import ApplicationServices
import ScreenCaptureKit
#endif

struct OpenAgentSamIntent: AppIntent {
    static let title: LocalizedStringResource = "Open AgentSam"
    static let description = IntentDescription("Open AgentSam to review device status and tasks.")
    static let openAppWhenRun = true
    func perform() async throws -> some IntentResult { .result() }
}

struct AgentSamShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: OpenAgentSamIntent(), phrases: ["Open \(.applicationName)"], shortTitle: "Open AgentSam", systemImageName: "diamond")
    }
}

@MainActor
struct NativeCapabilitiesView: View {
    @ObservedObject var model: WorkspaceModel
    @State private var enrolled = false
    @State private var visible = false
    @State private var visibilityGeneration = UUID()
    @State private var busy = false
    @State private var message: String?
    @State private var localModel: LocalCoreMLModel?
    @State private var inputs: [String: String] = [:]
    @State private var outputs: [String: String] = [:]
    @State private var modelPicker = false
    @State private var scopedURL: URL?
    @State private var metalResult: String?
    #if os(macOS)
    @StateObject private var desktop = DesktopContext()
    @State private var selectedPID: Int32?
    @State private var apps: [NSRunningApplication] = []
    @State private var pendingWindow: DesktopWindow?
    @State private var confirmRaise = false
    @State private var guest = IsolatedGuestRuntime()
    @State private var kernel: URL?
    @State private var disk: URL?
    @State private var guestPicker = false
    @State private var choosingKernel = true
    @State private var guestRunning = false
    @State private var confirmGuest = false
    @State private var keepAwakeDuringStart = false
    #endif
    private let gate = LocalApprovalGate()
    private var authority: (account: String, origin: String)? { model.nativeAuthority }
    private var store: BiometricApprovalKeyStore? {
        guard let authority else { return nil }
        return BiometricApprovalKeyStore(account: authority.account, origin: authority.origin)
    }
    var body: some View {
        Form {
            Section("Action approvals") {
                LabeledContent("Secure Enclave", value: BiometricApprovalKeyStore.hardwareAvailable ? "Available" : "Unavailable")
                LabeledContent("Biometrics", value: BiometricApprovalKeyStore.biometricsAvailable ? "Available" : "Unavailable")
                LabeledContent("Local approval key", value: enrolled ? "Set up" : "Not set up")
                Button("Set Up Approval Key") {
                    Task {
                        guard let store else { return }
                        busy = true; defer { busy = false }
                        do { _ = try await store.enroll(); enrolled = true; message = "Local approval key created." }
                        catch { message = error.localizedDescription }
                    }
                }.disabled(busy || enrolled || store == nil || !BiometricApprovalKeyStore.hardwareAvailable || !BiometricApprovalKeyStore.biometricsAvailable)
                Text("This key authorizes actions on this device. Hosted approvals are not granted by local biometrics.").font(.caption).foregroundStyle(.secondary)
            }
            #if os(macOS)
            Section("Screen context") {
                Label(desktop.status, systemImage: desktop.selecting ? "record.circle" : "rectangle.dashed")
                Button("Choose Window or Display") { desktop.choose() }.disabled(desktop.selecting)
                if let image = desktop.image {
                    Image(nsImage: image).resizable().scaledToFit().frame(maxHeight: 280)
                    Button("Clear Screen Context", role: .destructive) { desktop.clear() }
                }
                Text("One screenshot of the system-picker selection. Kept in memory, never sent to a server.").font(.caption).foregroundStyle(.secondary)
            }
            Section("Desktop interaction") {
                LabeledContent("Accessibility", value: desktop.trusted ? "Allowed" : "Not granted")
                Button("Request Accessibility Access") { desktop.requestAccess() }
                Button("Refresh Apps") { refreshApps() }
                Picker("Target app", selection: $selectedPID) {
                    Text("Choose an app").tag(nil as Int32?)
                    ForEach(apps, id: \.processIdentifier) { app in
                        Text(app.localizedName ?? "Application").tag(Optional(app.processIdentifier))
                    }
                }
                Button("Review Raise Window") {
                    do {
                        guard let selectedPID else { return }
                        pendingWindow = try DesktopWindow.focused(pid: selectedPID)
                        confirmRaise = true
                    } catch { message = error.localizedDescription }
                }.disabled(!desktop.trusted || selectedPID == nil || !enrolled || busy)
                Text("Only raises the explicitly selected window, after a signed biometric approval.").font(.caption).foregroundStyle(.secondary)
            }
            #endif
            Section("Local inference") {
                Button("Choose Core ML Model") { modelPicker = true }
                if let localModel {
                    ForEach(localModel.inputs) { input in
                        TextField(input.name, text: Binding(get: { inputs[input.name] ?? "" }, set: { inputs[input.name] = $0 }))
                    }
                    Button("Run Prediction") {
                        do { outputs = try localModel.predict(inputs); message = nil }
                        catch { outputs = [:]; message = error.localizedDescription }
                    }
                    ForEach(outputs.keys.sorted(), id: \.self) { name in
                        LabeledContent(name, value: outputs[name] ?? "")
                    }
                    Button("Unload Model", role: .destructive) { unloadModel() }
                }
                Button("Test Metal Compute") {
                    do { metalResult = try MetalComputeProbe.double([1, -2, 3.5]).map { String($0) }.joined(separator: ", ") }
                    catch { message = error.localizedDescription }
                }
                if let metalResult { LabeledContent("GPU result", value: metalResult) }
                Text("Core ML uses the local model's supported execution units. This interface supports scalar numeric inputs.").font(.caption).foregroundStyle(.secondary)
            }
            #if os(macOS)
            Section("Isolated guest") {
                Button(kernel == nil ? "Choose Linux Kernel" : kernel!.lastPathComponent) { choosingKernel = true; guestPicker = true }.disabled(guestRunning || busy)
                Button(disk == nil ? "Choose Guest Disk" : disk!.lastPathComponent) { choosingKernel = false; guestPicker = true }.disabled(guestRunning || busy)
                Toggle("Prevent idle sleep during guest startup", isOn: $keepAwakeDuringStart).disabled(guestRunning || busy)
                Button("Review Start Guest") { confirmGuest = true }
                    .disabled(kernel == nil || disk == nil || guestRunning || busy)
                if guestRunning {
                    Button("Stop Guest", role: .destructive) { Task { await stopGuest() } }.disabled(busy)
                }
                Text("2 CPUs, 1 GiB, read-only disk, no shared host folders or networking. Requires signed virtualization entitlement and compatible boot files.").font(.caption).foregroundStyle(.secondary)
            }
            #endif
            if let message { Section { Text(message).font(.callout).foregroundStyle(.secondary) } }
        }
        .formStyle(.grouped)
        .fileImporter(isPresented: $modelPicker, allowedContentTypes: [UTType(filenameExtension: "mlmodel") ?? .data, UTType(filenameExtension: "mlmodelc") ?? .package]) { result in
            unloadModel()
            do {
                let url = try result.get()
                if url.startAccessingSecurityScopedResource() { scopedURL = url }
                localModel = try LocalCoreMLModel(url: url)
                message = nil
            } catch { unloadModel(); message = error.localizedDescription }
        }
        .task {
            visible = true
            do { enrolled = try store?.hasLocalKey() ?? false }
            catch { message = error.localizedDescription }
            #if os(macOS)
            refreshApps()
            #endif
        }
        .onDisappear {
            visible = false
            visibilityGeneration = UUID()
            unloadModel()
            #if os(macOS)
            desktop.clear()
            Task { await stopGuest() }
            #endif
        }
        #if os(macOS)
        .confirmationDialog("Raise this window?", isPresented: $confirmRaise, presenting: pendingWindow) { window in
            Button("Approve and Raise") { Task { await raise(window) } }
        } message: { window in Text(window.label) }
        .fileImporter(isPresented: $guestPicker, allowedContentTypes: [.data]) { result in
            do { if choosingKernel { kernel = try result.get() } else { disk = try result.get() } }
            catch { message = error.localizedDescription }
        }
        .confirmationDialog("Start a local isolated Linux guest?", isPresented: $confirmGuest) {
            Button("Start Guest") { Task { await startGuest() } }
        } message: { Text("The selected kernel and disk will boot without network access or host mounts.") }
        #endif
    }
    private func unloadModel() {
        localModel = nil; inputs = [:]; outputs = [:]
        scopedURL?.stopAccessingSecurityScopedResource(); scopedURL = nil
    }
    #if os(macOS)
    private func refreshApps() {
        desktop.refreshAccess()
        apps = NSWorkspace.shared.runningApplications.filter { $0.activationPolicy == .regular && $0.processIdentifier != ProcessInfo.processInfo.processIdentifier }
            .sorted { ($0.localizedName ?? "") < ($1.localizedName ?? "") }
        if !apps.contains(where: { $0.processIdentifier == selectedPID }) { selectedPID = nil }
    }
    private func raise(_ window: DesktopWindow) async {
        guard let authority, let store, visible, !busy else { return }
        let generation = visibilityGeneration
        busy = true; defer { busy = false }
        do {
            let challenge = try await gate.begin(account: authority.account, origin: authority.origin, action: "raise window", resource: window.label)
            do {
                let signed = try await store.sign(challenge)
                guard visible, visibilityGeneration == generation, model.nativeAuthority?.account == authority.account, model.nativeAuthority?.origin == authority.origin else {
                    throw NativeApprovalError.denied
                }
                try await gate.consume(signed.receipt, trustedPublicKey: signed.publicKey)
                try window.raise()
                message = "Window raised with signed local approval."
            } catch { await gate.cancel(challenge); throw error }
        } catch { message = error.localizedDescription }
    }
    private func startGuest() async {
        guard let kernel, let disk, !busy else { return }
        busy = true; defer { busy = false }
        do {
            let assertion = keepAwakeDuringStart ? try NativePowerAssertion(reason: "AgentSam isolated guest startup") : nil
            defer { assertion?.release() }
            try await guest.start(.init(kernel: kernel, disk: disk))
            guestRunning = true
            if !visible { await stopGuest() } else { message = "Guest started." }
        }
        catch { message = error.localizedDescription }
    }
    private func stopGuest() async {
        guard guestRunning else { return }
        do { try await guest.stop(); guestRunning = false }
        catch { message = error.localizedDescription }
    }
    #endif
}

#if os(macOS)
@MainActor
private final class DesktopContext: NSObject, ObservableObject, SCContentSharingPickerObserver {
    @Published var image: NSImage?
    @Published var status = "No screen selected"
    @Published var selecting = false
    @Published var trusted = AXIsProcessTrusted()
    private var generation = UUID()
    func refreshAccess() { trusted = AXIsProcessTrusted() }
    func requestAccess() { trusted = AXIsProcessTrustedWithOptions(["AXTrustedCheckOptionPrompt": true] as CFDictionary) }
    func choose() {
        clear()
        let picker = SCContentSharingPicker.shared
        var configuration = SCContentSharingPickerConfiguration()
        configuration.allowedPickerModes = [.singleWindow, .singleDisplay]
        configuration.allowsChangingSelectedContent = false
        picker.defaultConfiguration = configuration
        picker.add(self); picker.isActive = true
        selecting = true; status = "Choose content in the system picker"
        picker.present()
    }
    func clear() {
        generation = UUID()
        SCContentSharingPicker.shared.remove(self)
        SCContentSharingPicker.shared.isActive = false
        selecting = false; image = nil; status = "No screen selected"
    }
    nonisolated func contentSharingPicker(_ picker: SCContentSharingPicker, didCancelFor stream: SCStream?) {
        Task { @MainActor in self.clear() }
    }
    nonisolated func contentSharingPickerStartDidFailWithError(_ error: any Error) {
        Task { @MainActor in self.clear(); self.status = "Screen selection failed" }
    }
    nonisolated func contentSharingPicker(_ picker: SCContentSharingPicker, didUpdateWith filter: SCContentFilter, for stream: SCStream?) {
        Task { @MainActor in
            guard self.selecting else { return }
            let current = self.generation
            self.status = "Capturing one screenshot"
            let configuration = SCStreamConfiguration()
            configuration.width = 1280; configuration.height = 720
            configuration.showsCursor = false
            do {
                let captured = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: configuration)
                guard current == self.generation else { return }
                self.clear()
                self.image = NSImage(cgImage: captured, size: .zero)
                self.status = "Capture complete · in-memory preview"
            } catch {
                guard current == self.generation else { return }
                self.clear(); self.status = "Capture unavailable: \(error.localizedDescription)"
            }
        }
    }
}

private struct DesktopWindow {
    let element: AXUIElement
    let pid: Int32
    let title: String
    let appName: String
    let launched: Date
    var label: String { "\(appName) — \(title) (PID \(pid))" }
    static func focused(pid: Int32) throws -> Self {
        guard AXIsProcessTrusted(), let app = NSRunningApplication(processIdentifier: pid), let launched = app.launchDate else { throw NativeApprovalError.denied }
        var item: CFTypeRef?
        guard AXUIElementCopyAttributeValue(AXUIElementCreateApplication(pid), kAXFocusedWindowAttribute as CFString, &item) == .success,
              let item, CFGetTypeID(item) == AXUIElementGetTypeID()
        else { throw NativeApprovalError.denied }
        let window = unsafeDowncast(item, to: AXUIElement.self)
        var raw: CFTypeRef?
        guard AXUIElementCopyAttributeValue(window, kAXTitleAttribute as CFString, &raw) == .success,
              let title = raw as? String, !title.isEmpty, title.utf8.count < 700
        else { throw NativeApprovalError.denied }
        return Self(element: window, pid: pid, title: title, appName: app.localizedName ?? "Application", launched: launched)
    }
    func raise() throws {
        let current = try Self.focused(pid: pid)
        guard current.launched == launched, current.title == title, CFEqual(current.element, element),
              AXUIElementPerformAction(element, kAXRaiseAction as CFString) == .success else {
            throw NativeApprovalError.denied
        }
    }
}
#endif
