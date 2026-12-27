import AgentSamRCHelperCore
import Foundation
import IOKit.pwr_mgt
import Security
import ServiceManagement

/// SMAppService background-service lifecycle for the bundled RC agent.
///
/// Registration is an app-bundle act: the plist must live in
/// `AgentSam.app/Contents/Library/LaunchAgents/` and the helper binary in
/// `Contents/MacOS/`, signed consistently with the app. From a loose
/// binary, an unsigned build, or a bundle missing the plist, every call
/// reports `unavailable`/`not_found` truthfully — the launchctl fallback
/// in the Rust shell (`agentsamd.rs`) remains the honest mechanism there,
/// and nothing here claims otherwise.
///
/// Under ad-hoc signing there is no team identity, so Background Task
/// Management attribution and approval stability churn per rebuild.
/// `signingIdentity()` names that state; it does not hide it.
enum ServiceLifecycle {
    static func status() -> ServiceStatus {
        guard Bundle.main.bundleIdentifier != nil else { return .unavailable }
        return map(SMAppService.agent(plistName: HelperBridge.servicePlistName).status)
    }

    static func register() throws -> ServiceStatus {
        guard Bundle.main.bundleIdentifier != nil else {
            throw HelperFailure("service_unavailable:no_app_bundle")
        }
        let service = SMAppService.agent(plistName: HelperBridge.servicePlistName)
        do {
            try service.register()
        } catch {
            // Registration can throw while still landing in
            // requiresApproval; report the real status, not the throw.
            let current = map(service.status)
            if current == .requiresApproval || current == .enabled {
                return current
            }
            throw HelperFailure("service_register_failed:\(error.localizedDescription)")
        }
        return map(service.status)
    }

    static func unregister() throws -> ServiceStatus {
        guard Bundle.main.bundleIdentifier != nil else {
            throw HelperFailure("service_unavailable:no_app_bundle")
        }
        let service = SMAppService.agent(plistName: HelperBridge.servicePlistName)
        do {
            try service.unregister()
        } catch {
            throw HelperFailure("service_unregister_failed:\(error.localizedDescription)")
        }
        return map(service.status)
    }

    private static func map(_ status: SMAppService.Status) -> ServiceStatus {
        switch status {
        case .notRegistered: return .notRegistered
        case .enabled: return .enabled
        case .requiresApproval: return .requiresApproval
        case .notFound: return .notFound
        @unknown default: return .unavailable
        }
    }

    /// Best-effort signing truth for status reporting. A team identifier
    /// means Developer ID (or App Store) signing; its absence on a signed
    /// binary means ad-hoc, with the identity-churn consequences that
    /// carries for Keychain ACLs, TCC, and Login Items approval.
    static func signingIdentity() -> SigningIdentity {
        var code: SecCode?
        guard SecCodeCopySelf([], &code) == errSecSuccess, let code else {
            return .unknown
        }
        var staticCode: SecStaticCode?
        guard SecCodeCopyStaticCode(code, [], &staticCode) == errSecSuccess,
              let staticCode else { return .unknown }
        var info: CFDictionary?
        let flags = SecCSFlags(rawValue: kSecCSSigningInformation)
        guard SecCodeCopySigningInformation(staticCode, flags, &info) == errSecSuccess,
              let dict = info as? [String: Any] else { return .unknown }
        if let team = dict[kSecCodeInfoTeamIdentifier as String] as? String,
           !team.isEmpty {
            return .developerId
        }
        if dict[kSecCodeInfoIdentifier as String] != nil {
            return .adHoc
        }
        return .unsigned
    }
}

struct HelperFailure: Error, CustomStringConvertible {
    var description: String
    init(_ description: String) { self.description = description }
}

/// Scoped power assertions: prevent idle system sleep only while a named
/// hold is active (remote session / presence), released explicitly or on
/// helper exit. This is the native, scoped equivalent of `caffeinate` —
/// never a permanent assertion and never a subprocess. The user can
/// disable no-sleep behavior entirely at the daemon layer
/// (`--disable-no-sleep`); the helper only holds what it is asked to hold.
final class PowerAssertions {
    private struct Hold {
        let assertionID: IOPMAssertionID
        let deadline: UInt64
    }
    private var holds: [String: Hold] = [:]

    // The OS owns the timeout. Forget expired references so a stale hold
    // cannot be reported as active or prevent a caller from acquiring anew.
    private func prune() {
        let now = DispatchTime.now().uptimeNanoseconds
        holds = holds.filter { $0.value.deadline > now }
    }

    var activeHolds: Int { prune(); return holds.count }

    func hold(id: String, reason: String?, ttlSeconds: Int) throws -> Int {
        guard !id.isEmpty, (1...3600).contains(ttlSeconds) else {
            throw HelperFailure("invalid_power_lease")
        }
        prune()
        // Same id is idempotent, not an implicit indefinite renewal.
        if holds[id] != nil { return holds.count }
        var assertionID: IOPMAssertionID = 0
        let name = "AgentSam Remote Control: \(reason ?? id)" as CFString
        let result = IOPMAssertionCreateWithDescription(
            kIOPMAssertionTypePreventUserIdleSystemSleep as CFString,
            name, nil, nil, nil, Double(ttlSeconds),
            kIOPMAssertionTimeoutActionRelease as CFString, &assertionID)
        guard result == kIOReturnSuccess else {
            throw HelperFailure("power_assertion_failed:\(result)")
        }
        holds[id] = Hold(assertionID: assertionID,
                         deadline: DispatchTime.now().uptimeNanoseconds + UInt64(ttlSeconds) * 1_000_000_000)
        return holds.count
    }

    func release(id: String) -> Int {
        prune()
        if let hold = holds.removeValue(forKey: id) {
            IOPMAssertionRelease(hold.assertionID)
        }
        return holds.count
    }

    func releaseAll() {
        prune()
        for hold in holds.values { IOPMAssertionRelease(hold.assertionID) }
        holds.removeAll()
    }
}
