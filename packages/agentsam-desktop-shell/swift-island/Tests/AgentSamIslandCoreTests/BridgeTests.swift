import XCTest
@testable import AgentSamIslandCore

final class BridgeTests: XCTestCase {
    func testParsesStateSnapshot() {
        XCTAssertEqual(
            HostMessage.parse(line: #"{"v":1,"type":"state","unreadCount":3,"signedIn":true}"#),
            .state(unreadCount: 3, signedIn: true)
        )
    }

    func testParsesNotify() {
        XCTAssertEqual(
            HostMessage.parse(line: #"{"v":1,"type":"notify","id":"n1","title":"Hi","body":"There"}"#),
            .notify(id: "n1", title: "Hi", body: "There")
        )
    }

    func testRejectsWrongVersionAndGarbage() {
        XCTAssertNil(HostMessage.parse(line: #"{"v":2,"type":"state","unreadCount":0,"signedIn":false}"#))
        XCTAssertNil(HostMessage.parse(line: "not json"))
        XCTAssertNil(HostMessage.parse(line: #"{"v":1,"type":"teleport"}"#))
    }

    func testRejectsOversizedOrNegativeState() {
        XCTAssertNil(HostMessage.parse(line: #"{"v":1,"type":"state","unreadCount":-1,"signedIn":true}"#))
        XCTAssertNil(HostMessage.parse(line: #"{"v":1,"type":"notify","id":"","title":"Hi","body":""}"#))
    }

    func testIncrementalFramingHandlesSplitUnicodeAndRejectsUnboundedInput() throws {
        var decoder = BridgeFrameDecoder()
        let bytes = Array("é\nsecond\n".utf8)
        XCTAssertEqual(try decoder.ingest(Data(bytes.prefix(1))), [])
        XCTAssertEqual(try decoder.ingest(Data(bytes.dropFirst())), ["é", "second"])
        try decoder.finish()
        XCTAssertThrowsError(try decoder.ingest(Data(repeating: 120, count: Bridge.maxFrameBytes + 1)))

        var partial = BridgeFrameDecoder()
        _ = try partial.ingest(Data("unfinished".utf8))
        XCTAssertThrowsError(try partial.finish())
        var malformed = BridgeFrameDecoder()
        XCTAssertThrowsError(try malformed.ingest(Data([255, 10])))
    }

    func testNativeStatusDoesNotMistakePendingSnapshotForSignedOut() {
        let pending = IslandMenu.entries(unreadCount: 0, signedIn: false, snapshotReceived: false)
        XCTAssertEqual(pending.first, .header("AgentSam — connecting"))
        XCTAssertTrue(pending.contains(.nativeStatus(title: "AgentSam Status…")))
    }

    func testFrameSizeIsBoundedOnBothSides() {
        let padding = String(repeating: " ", count: Bridge.maxFrameBytes)
        XCTAssertNil(HostMessage.parse(line: #"{"v":1,"type":"shutdown"}"# + padding))
        XCTAssertNil(IslandEvent.error(String(repeating: "x", count: Bridge.maxFrameBytes)).line())
        XCTAssertEqual(HostMessage.parse(line: #"{"v":1,"type":"shutdown"}"#), .shutdown)
    }

    func testCommandEventSerializesOnlyAllowlistedCommands() {
        XCTAssertEqual(
            IslandEvent.command("chat.quick_capture").line(),
            #"{"command":"chat.quick_capture","type":"command","v":1}"#
        )
        // A command the registry does not own can never leave the island.
        XCTAssertNil(IslandEvent.command("shell.rm_rf").line())
        XCTAssertNil(IslandEvent.command("").line())
    }

    func testReadyEventCarriesNotificationTruth() {
        let line = IslandEvent.ready(
            notifications: .unavailable,
            reason: "no app bundle identity",
            bundleIdentifier: nil
        ).line()
        XCTAssertNotNil(line)
        XCTAssertTrue(line!.contains(#""notifications":"unavailable""#))
        XCTAssertTrue(line!.contains(#""type":"ready""#))
    }

    func testMenuReflectsStateAndOnlyAllowlistedCommands() {
        let signedOut = IslandMenu.entries(unreadCount: 0, signedIn: false)
        XCTAssertEqual(signedOut.first, .header("AgentSam — not signed in"))

        let unread = IslandMenu.entries(unreadCount: 2, signedIn: true)
        XCTAssertEqual(unread.first, .header("AgentSam — 2 unread"))

        for entry in unread {
            if case .command(_, let command, _) = entry {
                XCTAssertTrue(IslandCommand.isAllowed(command), "menu command \(command) not allowlisted")
            }
        }
        XCTAssertTrue(unread.contains(.hostAction(title: "Quit AgentSam", action: .quit, keyEquivalent: nil)))
        XCTAssertTrue(unread.contains(.command(title: "Quick Capture", command: "chat.quick_capture", keyEquivalent: nil)))
    }

    func testMenuLinksAppleSettingsPanesWithNotificationTruth() {
        let denied = IslandMenu.entries(unreadCount: 0, signedIn: true, notifications: .denied)
        XCTAssertTrue(denied.contains(.hostAction(
            title: "Notifications — not granted…",
            action: .permissionNotifications,
            keyEquivalent: nil
        )))
        // Raw values are the Rust canonical owner's menu ids.
        XCTAssertEqual(HostAction.permissionFullDiskAccess.rawValue, "permission.full_disk_access")
        XCTAssertEqual(HostAction.permissionAutomationMessages.rawValue, "permission.automation_messages")
        XCTAssertEqual(HostAction.permissionLoginItems.rawValue, "permission.login_items")
        let granted = IslandMenu.entries(unreadCount: 0, signedIn: true, notifications: .authorized)
        XCTAssertTrue(granted.contains(.hostAction(
            title: "Notifications ✓…",
            action: .permissionNotifications,
            keyEquivalent: nil
        )))
    }
}
