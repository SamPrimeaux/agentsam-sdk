// AgentSamPush.swift -- APNs registration scaffold (NOT yet compiled).
//
// Wire-up after `tauri ios init` generates gen/apple on a Mac with Xcode:
// 1. Add this file to the app target in Xcode.
// 2. Enable Push Notifications capability (uses Entitlements.ios.plist).
// 3. Call AgentSamPush.register() after the user grants notification
//    permission -- never on first launch without context.
// 4. Forward the token to the backend ONLY once a token-upload endpoint
//    and schema are agreed. Until then, log state, store nothing remote.
import UIKit
import UserNotifications

enum AgentSamPush {
    static func register() {
        UNUserNotificationCenter.current().requestAuthorization(
            options: [.alert, .badge, .sound]
        ) { granted, _ in
            guard granted else { return }
            DispatchQueue.main.async {
                UIApplication.shared.registerForRemoteNotifications()
            }
        }
    }

    // Call from application(_:didRegisterForRemoteNotificationsWithDeviceToken:)
    static func didRegister(deviceToken: Data) -> String {
        deviceToken.map { String(format: "%02x", $0) }.joined()
    }
}
