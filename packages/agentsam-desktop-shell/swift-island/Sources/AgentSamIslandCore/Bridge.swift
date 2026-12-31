import Foundation

/// Narrow bridge between the Rust/Tauri host and the Swift island.
///
/// Transport: one JSON object per line. Host writes to the helper's stdin;
/// helper writes events to stdout. Versioned (`v: 1`) like the existing
/// `agentsam://native-menu` contract. The island holds no authoritative
/// state: the host pushes a snapshot, the island renders it and reports the
/// user's action back. Command ids are owned by the frontend registry
/// (`apps/local-studio/frontend/src/lib/commands/native-commands.ts`); the
/// island may only emit ids on `IslandCommand.allowlist`, and the host
/// re-validates against the same list before dispatching.
public enum Bridge {
    public static let version = 1
    /// Maximum encoded JSON frame size (bytes, excluding newline).
    public static let maxFrameBytes = 16 * 1024
    /// Notification category registered with UserNotifications. Actions are
    /// fixed until the registry grows an approval command; the island never
    /// invents approve/deny semantics the product does not have.
    public static let notificationCategory = "agentsam.alert"
    public static let notificationActionOpen = "open"
    public static let notificationActionQuickCapture = "chat.quick_capture"
}

/// Commands the island is allowed to ask the host to run. Every id must exist
/// in the frontend command registry; a contract test in the desktop shell
/// package asserts that, so this list cannot drift into dead commands.
public enum IslandCommand {
    public static let allowlist: Set<String> = [
        "chat.quick_capture",
        "chat.new",
        "settings.open",
        "app.check_updates",
        "shell.new_terminal",
        "shell.execution_profiles",
        "folder.open_with",
        "view.open_terminal",
    ]

    public static func isAllowed(_ command: String) -> Bool {
        allowlist.contains(command)
    }
}

/// Host actions are window/process concerns the Rust shell owns directly;
/// they are not frontend registry commands.
public enum HostAction: String, Codable {
    case open
    case quit
    /// Apple System Settings panes. Raw values match the Rust canonical
    /// owner (`macos_permissions::Permission::menu_id`); the host opens
    /// the real pane, the island never builds its own permissions UI.
    case permissionFullDiskAccess = "permission.full_disk_access"
    case permissionAutomationMessages = "permission.automation_messages"
    case permissionNotifications = "permission.notifications"
    case permissionLoginItems = "permission.login_items"
}

/// Incremental JSON-lines decoding for a byte stream. Unlike readLine(),
/// the decoder caps the buffer before allocating a potentially huge frame.
/// A partial/invalid frame is a protocol error, never a valid host message.
public struct BridgeFrameDecoder {
    public enum FrameError: Error { case oversized, invalidUTF8, incomplete }
    private var pending = Data()

    public init() {}

    public mutating func ingest(_ data: Data) throws -> [String] {
        var lines: [String] = []
        for byte in data {
            if byte == 10 {
                guard let line = String(data: pending, encoding: .utf8) else {
                    throw FrameError.invalidUTF8
                }
                lines.append(line)
                pending.removeAll(keepingCapacity: true)
            } else {
                guard pending.count < Bridge.maxFrameBytes else { throw FrameError.oversized }
                pending.append(byte)
            }
        }
        return lines
    }

    public func finish() throws {
        if !pending.isEmpty { throw FrameError.incomplete }
    }
}

// MARK: - Host -> island

public enum HostMessage: Equatable {
    /// Snapshot of the only state the menu bar renders. Pushed by the host
    /// from the same account-bound notification sync that feeds the tray.
    case state(unreadCount: Int, signedIn: Bool)
    /// Present a native notification with actions.
    case notify(id: String, title: String, body: String)
    case shutdown

    private struct Wire: Decodable {
        var v: Int
        var type: String
        var unreadCount: Int?
        var signedIn: Bool?
        var id: String?
        var title: String?
        var body: String?
    }

    /// Parse one bridge line. Returns nil for anything malformed, from a
    /// newer protocol version, or missing required fields: the island logs
    /// and keeps running rather than guessing.
    public static func parse(line: String) -> HostMessage? {
        guard line.utf8.count <= Bridge.maxFrameBytes,
              let data = line.data(using: .utf8),
              let wire = try? JSONDecoder().decode(Wire.self, from: data),
              wire.v == Bridge.version
        else { return nil }
        switch wire.type {
        case "state":
            guard let unread = wire.unreadCount, let signedIn = wire.signedIn,
                  unread >= 0, unread <= 1_000_000
            else { return nil }
            return .state(unreadCount: unread, signedIn: signedIn)
        case "notify":
            guard let id = wire.id, !id.isEmpty, id.count <= 128,
                  let title = wire.title, !title.isEmpty, title.count <= 200,
                  let body = wire.body, body.count <= 600
            else { return nil }
            return .notify(id: id, title: title, body: body)
        case "shutdown":
            return .shutdown
        default:
            return nil
        }
    }
}

// MARK: - Island -> host

public enum NotificationAuthorization: String, Codable {
    case authorized
    case denied
    case notDetermined
    /// No app bundle (loose binary / `swift run`) or the OS refused:
    /// notifications cannot be presented from this process. The host keeps
    /// its existing notification plugin path; nothing claims otherwise.
    case unavailable
}

public enum IslandEvent: Equatable {
    case ready(notifications: NotificationAuthorization, reason: String?, bundleIdentifier: String?)
    case status(notifications: NotificationAuthorization, reason: String?)
    case command(String)
    case hostAction(HostAction)
    case notificationAction(notificationId: String, action: String)
    case notificationResult(notificationId: String, delivered: Bool, reason: String?)
    case error(String)

    private struct Wire: Encodable {
        var v: Int
        var type: String
        var notifications: String?
        var reason: String?
        var bundleIdentifier: String?
        var command: String?
        var action: String?
        var notificationId: String?
        var delivered: Bool?
        var message: String?
    }

    /// Serialize as one bridge line (no trailing newline). Command events
    /// outside the allowlist serialize to nil: the island cannot emit a
    /// command the registry does not own, even if its UI is tricked.
    public func line() -> String? {
        let wire: Wire
        switch self {
        case let .ready(notifications, reason, bundleIdentifier):
            wire = Wire(v: Bridge.version, type: "ready",
                        notifications: notifications.rawValue, reason: reason,
                        bundleIdentifier: bundleIdentifier)
        case let .status(notifications, reason):
            wire = Wire(v: Bridge.version, type: "status",
                        notifications: notifications.rawValue, reason: reason)
        case let .command(command):
            guard IslandCommand.isAllowed(command) else { return nil }
            wire = Wire(v: Bridge.version, type: "command", command: command)
        case let .hostAction(action):
            wire = Wire(v: Bridge.version, type: "host_action", action: action.rawValue)
        case let .notificationAction(notificationId, action):
            wire = Wire(v: Bridge.version, type: "notification_action",
                        action: action, notificationId: notificationId)
        case let .notificationResult(notificationId, delivered, reason):
            wire = Wire(v: Bridge.version, type: "notification_result",
                        reason: reason, notificationId: notificationId,
                        delivered: delivered)
        case let .error(message):
            wire = Wire(v: Bridge.version, type: "error", message: message)
        }
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        guard let data = try? encoder.encode(wire), data.count <= Bridge.maxFrameBytes else { return nil }
        return String(data: data, encoding: .utf8)
    }
}

// MARK: - Menu model

/// One row of the menu bar extra menu, as data. The AppKit layer renders
/// this verbatim; keeping it pure makes the menu testable without AppKit.
public enum MenuEntry: Equatable {
    /// Disabled status line (unread count / sign-in truth).
    case header(String)
    case separator
    /// Presentation owned by the Swift island, not a host RPC command.
    case nativeStatus(title: String)
    case command(title: String, command: String, keyEquivalent: String?)
    case hostAction(title: String, action: HostAction, keyEquivalent: String?)
}

public enum IslandMenu {
    public static func entries(
        unreadCount: Int,
        signedIn: Bool,
        notifications: NotificationAuthorization = .unavailable,
        snapshotReceived: Bool = true
    ) -> [MenuEntry] {
        let header: String
        if !snapshotReceived {
            header = "AgentSam — connecting"
        } else if !signedIn {
            header = "AgentSam — not signed in"
        } else if unreadCount > 0 {
            header = "AgentSam — \(unreadCount) unread"
        } else {
            header = "AgentSam — no unread notifications"
        }
        return [
            .header(header),
            .nativeStatus(title: "AgentSam Status…"),
            .separator,
            .hostAction(title: "Open Dashboard", action: .open, keyEquivalent: nil),
            .command(title: "Quick Capture", command: "chat.quick_capture", keyEquivalent: nil),
            .command(title: "New Chat", command: "chat.new", keyEquivalent: nil),
            .separator,
            .command(title: "New Terminal", command: "shell.new_terminal", keyEquivalent: nil),
            .command(title: "Terminal Profiles…", command: "shell.execution_profiles", keyEquivalent: nil),
            .command(title: "Open Workspace In…", command: "folder.open_with", keyEquivalent: nil),
            .command(title: "Open Terminal", command: "view.open_terminal", keyEquivalent: nil),
            .separator,
            .command(title: "Settings…", command: "settings.open", keyEquivalent: nil),
            .header("macOS Permissions"),
            .hostAction(title: "Full Disk Access (iMessage)…", action: .permissionFullDiskAccess, keyEquivalent: nil),
            .hostAction(title: "Automation — Messages…", action: .permissionAutomationMessages, keyEquivalent: nil),
            .hostAction(
                title: "Notifications\(notifications == .authorized ? " ✓" : notifications == .denied ? " — not granted" : " — check in Settings")…",
                action: .permissionNotifications,
                keyEquivalent: nil
            ),
            .hostAction(title: "Login Items & Background…", action: .permissionLoginItems, keyEquivalent: nil),
            .command(title: "Check for Updates…", command: "app.check_updates", keyEquivalent: nil),
            .separator,
            .hostAction(title: "Quit AgentSam", action: .quit, keyEquivalent: nil),
        ]
    }
}
