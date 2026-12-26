import AppKit
import AgentSamIslandCore
import Foundation
import SwiftUI
import UserNotifications

// AgentSam Swift island: menu bar extra + native notifications with actions.
//
// The Rust/Tauri shell spawns this helper (bundled beside the app binary),
// pushes state snapshots, and receives user actions back over JSON lines.
// This process owns presentation only: no account, no session, no tools, no
// persisted state. If it dies, the host restores its Tauri tray and keeps
// using the notification plugin; if it never starts (not bundled, unsigned
// loose binary, non-macOS), the shell behaves exactly as it did before.
//
// Signing truth: UserNotifications needs an app bundle identity. Bundled
// inside AgentSam.app, notifications attribute to the app.
// Run loose (`swift run`, no bundle) the menu bar extra still works but
// notifications report `unavailable` instead of crashing or pretending.

// UserNotifications callbacks and AppKit actions may arrive concurrently.
// A single writer preserves JSON-line framing and never blocks AppKit on pipe I/O.
private let bridgeOutput = DispatchQueue(label: "agentsam.island.bridge-output")

func emit(_ event: IslandEvent) {
    guard let line = event.line() else { return }
    let bytes = Data((line + "\n").utf8)
    bridgeOutput.async {
        do {
            try FileHandle.standardOutput.write(contentsOf: bytes)
        } catch {
            // The host disappeared: the helper has no authority to run alone.
            DispatchQueue.main.async { NSApp.terminate(nil) }
        }
    }
}

final class IslandDelegate: NSObject, NSApplicationDelegate, UNUserNotificationCenterDelegate {
    private var statusItem: NSStatusItem?
    private var statusWindow: NSWindow?
    private let presentation = NativeStatusModel()
    private var unreadCount = 0
    private var signedIn = false
    private var snapshotReceived = false
    private var notifications: NotificationAuthorization = .unavailable
    private var notificationsReason: String? = "not initialized"

    func applicationDidFinishLaunching(_ notification: Notification) {
        buildStatusItem()
        rebuildMenu()
        startBridgeReader()
        setUpNotifications()
        emit(.ready(
            notifications: notifications,
            reason: notificationsReason,
            bundleIdentifier: Bundle.main.bundleIdentifier
        ))
    }

    // MARK: Menu bar extra

    private func buildStatusItem() {
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        if let button = item.button {
            // Template symbol so the extra follows menu bar appearance
            // (light/dark, tint) like a first-party extra. Companion mark
            // replaces this once approved art is bundled.
            let image = NSImage(systemSymbolName: "sparkles", accessibilityDescription: "AgentSam")
            image?.isTemplate = true
            button.image = image
            button.toolTip = "AgentSam"
        }
        statusItem = item
    }

    private func rebuildMenu() {
        guard let statusItem else { return }
        if let button = statusItem.button {
            button.title = unreadCount > 0 ? " \(unreadCount)" : ""
            button.toolTip = !snapshotReceived
                ? "AgentSam — connecting"
                : signedIn
                    ? (unreadCount > 0 ? "AgentSam — \(unreadCount) unread" : "AgentSam — no unread notifications")
                    : "AgentSam — not signed in"
        }
        presentation.update(
            snapshotReceived: snapshotReceived,
            signedIn: signedIn,
            unreadCount: unreadCount,
            notifications: notifications
        )
        let menu = NSMenu()
        for entry in IslandMenu.entries(unreadCount: unreadCount, signedIn: signedIn,
                                        notifications: notifications, snapshotReceived: snapshotReceived) {
            switch entry {
            case .header(let title):
                let item = NSMenuItem(title: title, action: nil, keyEquivalent: "")
                item.isEnabled = false
                menu.addItem(item)
            case .separator:
                menu.addItem(.separator())
            case .nativeStatus(let title):
                let item = NSMenuItem(title: title, action: #selector(openNativeStatus), keyEquivalent: "")
                item.target = self
                menu.addItem(item)
            case .command(let title, let command, _):
                let item = NSMenuItem(title: title, action: #selector(menuCommand(_:)), keyEquivalent: "")
                item.target = self
                item.representedObject = command
                menu.addItem(item)
            case .hostAction(let title, let action, _):
                let item = NSMenuItem(title: title, action: #selector(menuHostAction(_:)), keyEquivalent: "")
                item.target = self
                item.representedObject = action.rawValue
                menu.addItem(item)
            }
        }
        statusItem.menu = menu
    }

    @objc private func openNativeStatus() {
        if statusWindow == nil {
            let controller = NSHostingController(rootView: NativeStatusView(
                model: presentation,
                command: { emit(.command($0)) },
                hostAction: { emit(.hostAction($0)) }
            ))
            let window = NSWindow(contentViewController: controller)
            window.title = "AgentSam Status"
            window.styleMask = [.titled, .closable, .miniaturizable]
            window.isReleasedWhenClosed = false
            window.center()
            statusWindow = window
        }
        NSApp.activate(ignoringOtherApps: true)
        statusWindow?.makeKeyAndOrderFront(nil)
    }

    @objc private func menuCommand(_ sender: NSMenuItem) {
        guard let command = sender.representedObject as? String else { return }
        emit(.command(command))
    }

    @objc private func menuHostAction(_ sender: NSMenuItem) {
        guard let raw = sender.representedObject as? String,
              let action = HostAction(rawValue: raw) else { return }
        emit(.hostAction(action))
    }

    // MARK: Notifications

    private func setUpNotifications() {
        // UNUserNotificationCenter.current() traps in a process with no app
        // bundle. Guard first and report the truth to the host.
        guard Bundle.main.bundleIdentifier != nil else {
            notifications = .unavailable
            notificationsReason = "no app bundle identity (loose binary); notifications stay on the host plugin path"
            return
        }
        let center = UNUserNotificationCenter.current()
        center.delegate = self
        let open = UNNotificationAction(
            identifier: Bridge.notificationActionOpen,
            title: "Open",
            options: [.foreground]
        )
        let quickCapture = UNNotificationAction(
            identifier: Bridge.notificationActionQuickCapture,
            title: "Quick Capture",
            options: [.foreground]
        )
        let category = UNNotificationCategory(
            identifier: Bridge.notificationCategory,
            actions: [open, quickCapture],
            intentIdentifiers: [],
            options: []
        )
        center.setNotificationCategories([category])
        notifications = .notDetermined
        notificationsReason = nil
        center.getNotificationSettings { [weak self] settings in
            DispatchQueue.main.async {
                guard let self else { return }
                switch settings.authorizationStatus {
                case .authorized, .provisional, .ephemeral:
                    self.notifications = .authorized
                    self.notificationsReason = nil
                    emit(.status(notifications: .authorized, reason: nil))
                case .denied:
                    self.notifications = .denied
                    self.notificationsReason = "notifications denied in System Settings; host plugin path remains"
                    emit(.status(notifications: .denied, reason: self.notificationsReason))
                case .notDetermined:
                    self.requestAuthorization()
                @unknown default:
                    self.notifications = .unavailable
                    self.notificationsReason = "unknown notification authorization status"
                    emit(.status(notifications: .unavailable, reason: self.notificationsReason))
                }
                self.rebuildMenu()
            }
        }
    }

    private func requestAuthorization() {
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .badge, .sound]) { granted, error in
            DispatchQueue.main.async { [weak self] in
                guard let self else { return }
                if granted {
                    self.notifications = .authorized
                    self.notificationsReason = nil
                } else {
                    self.notifications = .denied
                    self.notificationsReason = error.map { "authorization refused: \($0.localizedDescription)" }
                        ?? "authorization not granted; host plugin path remains"
                }
                self.rebuildMenu()
                emit(.status(notifications: self.notifications, reason: self.notificationsReason))
            }
        }
    }

    private func present(id: String, title: String, body: String) {
        guard notifications == .authorized, Bundle.main.bundleIdentifier != nil else {
            emit(.notificationResult(
                notificationId: id,
                delivered: false,
                reason: notificationsReason ?? "notifications \(notifications.rawValue)"
            ))
            return
        }
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = body
        content.categoryIdentifier = Bridge.notificationCategory
        content.sound = .default
        let request = UNNotificationRequest(identifier: id, content: content, trigger: nil)
        UNUserNotificationCenter.current().add(request) { error in
            if let error {
                emit(.notificationResult(
                    notificationId: id,
                    delivered: false,
                    reason: error.localizedDescription
                ))
            } else {
                emit(.notificationResult(notificationId: id, delivered: true, reason: nil))
            }
        }
    }

    // Foreground presentation: Focus/Do Not Disturb still applies at the OS
    // level; this only says a banner is welcome while the app is active.
    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        completionHandler([.banner, .list, .sound])
    }

    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void
    ) {
        let action: String
        switch response.actionIdentifier {
        case UNNotificationDefaultActionIdentifier, Bridge.notificationActionOpen:
            action = Bridge.notificationActionOpen
        case UNNotificationDismissActionIdentifier:
            action = "dismiss"
        default:
            action = response.actionIdentifier
        }
        emit(.notificationAction(
            notificationId: response.notification.request.identifier,
            action: action
        ))
        completionHandler()
    }

    // MARK: Bridge reader

    private func startBridgeReader() {
        // Blocking line reader off the main thread; UI work hops back.
        // EOF means the host went away: exit rather than orphan a menu
        // bar extra with nobody behind it.
        Thread.detachNewThread { [weak self] in
            var decoder = BridgeFrameDecoder()
            do {
                while let bytes = try FileHandle.standardInput.read(upToCount: 4096), !bytes.isEmpty {
                    for line in try decoder.ingest(bytes) {
                        let trimmed = line.trimmingCharacters(in: .whitespaces)
                        if trimmed.isEmpty { continue }
                        guard let message = HostMessage.parse(line: trimmed) else {
                            emit(.error("unparseable host message dropped"))
                            continue
                        }
                        DispatchQueue.main.async { self?.handle(message) }
                    }
                }
                try decoder.finish()
            } catch {
                emit(.error("invalid host frame; closing native helper"))
            }
            DispatchQueue.main.async { NSApp.terminate(nil) }
        }
    }

    private func handle(_ message: HostMessage) {
        switch message {
        case .state(let unread, let signedIn):
            // Snapshot polling must not rebuild an identical native menu.
            guard !snapshotReceived || unreadCount != unread || self.signedIn != signedIn else { return }
            snapshotReceived = true
            unreadCount = unread
            self.signedIn = signedIn
            rebuildMenu()
        case .notify(let id, let title, let body):
            present(id: id, title: title, body: body)
        case .shutdown:
            NSApp.terminate(nil)
        }
    }
}

let app = NSApplication.shared
let delegate = IslandDelegate()
app.delegate = delegate
app.setActivationPolicy(.accessory)
app.run()
