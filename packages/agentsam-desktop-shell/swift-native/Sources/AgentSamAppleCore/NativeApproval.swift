import CryptoKit
import Foundation
import LocalAuthentication
import Security

public enum NativeApprovalError: Error, LocalizedError {
    case unavailable, notEnrolled, invalidChallenge, denied, keychain(OSStatus), malformedKey, alreadyEnrolled
    public var errorDescription: String? {
        switch self {
        case .unavailable: return "Secure Enclave or biometrics unavailable."
        case .notEnrolled: return "Set up the approval key on this device first."
        case .invalidChallenge: return "This action approval is invalid or expired."
        case .denied: return "Biometric approval was not granted."
        case .keychain(let status): return "Secure key storage is unavailable (\(status))."
        case .malformedKey: return "The existing approval key cannot be opened. No replacement was created."
        case .alreadyEnrolled: return "This account already has a local approval key."
        }
    }
}

// An approval receipt binds the exact account, origin, user-visible action,
// resource, audience, nonce and deadline. It is not a background RC key or a
// hosted authorization. Hosted decisions require a server-issued challenge
// and an atomic server-side consumption protocol.
public struct NativeApprovalChallenge: Codable, Equatable, Sendable {
    public let audience: String
    public let account: String
    public let origin: String
    public let action: String
    public let resource: String
    public let nonce: String
    public let issuedAt: Int64
    public let expiresAt: Int64

    public init(account: String, origin: String, action: String, resource: String, now: Date = .now) throws {
        guard !account.isEmpty, !origin.isEmpty, !action.isEmpty, !resource.isEmpty,
              [account, origin, action, resource].allSatisfy({ $0.utf8.count <= 1024 })
        else { throw NativeApprovalError.invalidChallenge }
        var random = Data(count: 32)
        let status = random.withUnsafeMutableBytes { SecRandomCopyBytes(kSecRandomDefault, 32, $0.baseAddress!) }
        guard status == errSecSuccess else { throw NativeApprovalError.unavailable }
        self.audience = "agentsam.apple.local-approval.v1"
        self.account = account; self.origin = origin; self.action = action; self.resource = resource
        self.nonce = random.base64URLEncoded
        self.issuedAt = Int64(now.timeIntervalSince1970)
        self.expiresAt = issuedAt + 120
    }
    public func bytes() throws -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        return try encoder.encode(self)
    }
    public func isValid(at date: Date) -> Bool {
        let now = Int64(date.timeIntervalSince1970)
        let (duration, overflow) = expiresAt.subtractingReportingOverflow(issuedAt)
        return audience == "agentsam.apple.local-approval.v1" && issuedAt <= now && now < expiresAt &&
            !overflow && duration == 120 && nonce.count == 43
    }
}
extension Data {
    var base64URLEncoded: String {
        base64EncodedString().replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }
}

public struct NativeSignedApproval: Codable, Equatable, Sendable {
    public let challenge: NativeApprovalChallenge
    public let signature: Data // ES256 raw r||s, no private material
    public init(challenge: NativeApprovalChallenge, signature: Data) { self.challenge = challenge; self.signature = signature }
    public func verify(expected: NativeApprovalChallenge, trustedPublicKey: Data, now: Date = .now) -> Bool {
        guard challenge == expected, challenge.isValid(at: now),
              let key = try? P256.Signing.PublicKey(x963Representation: trustedPublicKey),
              let sig = try? P256.Signing.ECDSASignature(rawRepresentation: signature),
              let bytes = try? challenge.bytes() else { return false }
        return key.isValidSignature(sig, for: bytes)
    }
}

/// In-memory one-shot consumption; scoped to a foreground operation. A
/// receipt cannot be replayed or substituted for another action.
public actor LocalApprovalGate {
    private var pending: [String: NativeApprovalChallenge] = [:]
    public init() {}
    public func begin(account: String, origin: String, action: String, resource: String, now: Date = .now) throws -> NativeApprovalChallenge {
        pending = pending.filter { $0.value.isValid(at: now) }
        guard pending.count < 16 else { throw NativeApprovalError.denied }
        let challenge = try NativeApprovalChallenge(account: account, origin: origin, action: action, resource: resource, now: now)
        pending[challenge.nonce] = challenge
        return challenge
    }
    public func cancel(_ challenge: NativeApprovalChallenge) { pending.removeValue(forKey: challenge.nonce) }
    public func consume(_ signed: NativeSignedApproval, trustedPublicKey: Data, now: Date = .now) throws {
        guard let expected = pending.removeValue(forKey: signed.challenge.nonce),
              signed.verify(expected: expected, trustedPublicKey: trustedPublicKey, now: now)
        else { throw NativeApprovalError.invalidChallenge }
    }
}

/// Foreground-only, distinct Secure Enclave key; no keychain/software fallback
/// or automatic renewal. The persisted blob is an enclave reference.
@MainActor
public final class BiometricApprovalKeyStore {
    private static let service = "com.inneranimalmedia.agentsam.apple.approval-key.v1"
    private let label: String
    private let account: String
    private let origin: String
    public init(account: String, origin: String) {
        self.account = account; self.origin = origin
        // Unambiguous, per-account/per-installation scope; no host-specific default.
        let pair = (try? JSONEncoder().encode([origin, account])) ?? Data()
        label = Data(SHA256.hash(data: pair)).base64URLEncoded
    }
    public static var hardwareAvailable: Bool { SecureEnclave.isAvailable }
    public static var biometricsAvailable: Bool {
        LAContext().canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil)
    }
    private func query() -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: Self.service,
         kSecAttrAccount as String: label,
         kSecUseDataProtectionKeychain as String: true]
    }
    private func stored() throws -> Data? {
        var q = query()
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        let status = SecItemCopyMatching(q as CFDictionary, &item)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess else { throw NativeApprovalError.keychain(status) }
        guard let blob = item as? Data, !blob.isEmpty else { throw NativeApprovalError.malformedKey }
        return blob
    }
    public func hasLocalKey() throws -> Bool { try stored() != nil }

    private func authenticate(reason: String) async throws -> LAContext {
        guard Self.hardwareAvailable, Self.biometricsAvailable else { throw NativeApprovalError.unavailable }
        let context = LAContext()
        context.touchIDAuthenticationAllowableReuseDuration = 0
        context.localizedFallbackTitle = ""
        do {
            guard try await context.evaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, localizedReason: reason)
            else { throw NativeApprovalError.denied }
        } catch { throw NativeApprovalError.denied }
        return context
    }
    public func enroll() async throws -> Data {
        guard try stored() == nil else { throw NativeApprovalError.alreadyEnrolled }
        let context = try await authenticate(reason: "Set up this device’s AgentSam action approval key.")
        defer { context.invalidate() }
        var error: Unmanaged<CFError>?
        guard let access = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
                [.privateKeyUsage, .biometryCurrentSet], &error)
        else { throw NativeApprovalError.unavailable }
        let privateKey = try SecureEnclave.P256.Signing.PrivateKey(accessControl: access, authenticationContext: context)
        var q = query()
        q[kSecValueData as String] = privateKey.dataRepresentation
        q[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        let status = SecItemAdd(q as CFDictionary, nil)
        guard status == errSecSuccess else { throw NativeApprovalError.keychain(status) }
        return privateKey.publicKey.x963Representation
    }
    public func sign(_ challenge: NativeApprovalChallenge) async throws -> (receipt: NativeSignedApproval, publicKey: Data) {
        guard challenge.account == account, challenge.origin == origin, challenge.isValid(at: .now) else { throw NativeApprovalError.invalidChallenge }
        guard let blob = try stored() else { throw NativeApprovalError.notEnrolled }
        let context = try await authenticate(reason: "Approve \(challenge.action) for \(challenge.resource).")
        defer { context.invalidate() }
        guard challenge.account == account, challenge.origin == origin, challenge.isValid(at: .now) else { throw NativeApprovalError.invalidChallenge }
        let key: SecureEnclave.P256.Signing.PrivateKey
        do { key = try .init(dataRepresentation: blob, authenticationContext: context) }
        catch { throw NativeApprovalError.malformedKey }
        let signature = try key.signature(for: challenge.bytes()).rawRepresentation
        return (NativeSignedApproval(challenge: challenge, signature: signature), key.publicKey.x963Representation)
    }
}
