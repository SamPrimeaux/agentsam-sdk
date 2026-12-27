import Foundation

/// Narrow IPC between AgentSam daemons and the RC native helper.
///
/// Transport: one JSON object per line, request/response correlated by
/// `id`, versioned (`v: 1`) like the Swift island bridge. The helper is the
/// single native owner of the device signing key, the SMAppService
/// background-service registration, and power assertions; daemons ask, the
/// helper decides. Only commands on `HelperCommand.allowlist` exist, and
/// unknown commands are rejected, never guessed.
public enum HelperBridge {
    public static let version = 1
    /// LaunchAgent label / SMAppService agent plist name. The plist ships in
    /// `AgentSam.app/Contents/Library/LaunchAgents/`; registration is an
    /// app-bundle act and reports `requires_approval` truthfully.
    public static let serviceLabel = "com.inneranimalmedia.agentsam-rc"
    public static let servicePlistName = "com.inneranimalmedia.agentsam-rc.plist"
    /// Keychain service namespace for device-key material references. The
    /// private key itself is Enclave-resident or a non-exportable Keychain
    /// key; at most an Enclave `dataRepresentation` blob (useless off this
    /// device) is stored as a generic-password item under this service.
    public static let keychainService = "com.inneranimalmedia.agentsam-rc.device-key"
}

public enum HelperCommand {
    public static let allowlist: Set<String> = [
        "key.ensure",
        "key.sign",
        "key.status",
        "service.register",
        "service.status",
        "service.unregister",
        "power.hold",
        "power.release",
        "platform.status",
    ]

    public static func isAllowed(_ command: String) -> Bool {
        allowlist.contains(command)
    }
}

/// Where the device private key actually lives. Reported, never assumed:
/// callers surface this verbatim so a fallback can never masquerade as
/// Secure Enclave. There is no plaintext-file storage class on Apple
/// platforms by design.
public enum StorageClass: String, Codable {
    case secureEnclave = "secure_enclave"
    case keychain = "keychain"
    /// No key exists yet, or no secure store is available. Signing fails
    /// closed in this state; nothing silently downgrades.
    case unavailable = "unavailable"
}

/// SMAppService registration truth. `requiresApproval` means the user must
/// allow the background item in System Settings > General > Login Items;
/// it is a successful registration awaiting a human, not an error and not
/// a running service.
public enum ServiceStatus: String, Codable {
    case notRegistered = "not_registered"
    case enabled = "enabled"
    case requiresApproval = "requires_approval"
    case notFound = "not_found"
    /// No app bundle (loose binary / `swift run`), unsigned identity, or
    /// the OS refused: SMAppService cannot be claimed from this process.
    /// The launchctl fallback path remains the honest mechanism there.
    case unavailable = "unavailable"
}

/// Code-signing identity truth. Ad-hoc signing (`signingIdentity: "-"`)
/// gives no team identity: Keychain ACLs, TCC grants, and Background Task
/// Management attribution churn on every rebuild. Status reporting names
/// this instead of letting prompts look like bugs.
public enum SigningIdentity: String, Codable {
    case developerId = "developer_id"
    case adHoc = "ad_hoc"
    case unsigned = "unsigned"
    case unknown = "unknown"
}

public struct HelperRequest: Equatable {
    public var id: String
    public var command: String
    /// base64url payload for `key.sign` (the exact bytes to sign; the
    /// helper signs ES256 over SHA-256 of these bytes and nothing else).
    public var payloadBase64URL: String?
    /// Caller-chosen hold identifier for `power.hold` / `power.release`.
    /// Assertions are reference-counted per hold id and scoped to the
    /// caller session, never held permanently.
    public var holdId: String?
    /// Human-readable reason surfaced in power-assertion listings.
    public var reason: String?
    public var ttlSeconds: Int?
    /// Per-instance key scope for key.* commands. Distinct instances on
    /// one hardware must never share key material; nil = legacy default.
    public var keyLabel: String?

    public init(id: String, command: String, payloadBase64URL: String? = nil,
                holdId: String? = nil, reason: String? = nil,
                keyLabel: String? = nil, ttlSeconds: Int? = nil) {
        self.id = id
        self.command = command
        self.payloadBase64URL = payloadBase64URL
        self.holdId = holdId
        self.reason = reason
        self.keyLabel = keyLabel
        self.ttlSeconds = ttlSeconds
    }

    private struct Wire: Decodable {
        var v: Int
        var id: String
        var command: String
        var payload: String?
        var holdId: String?
        var reason: String?
        var keyLabel: String?
        var ttlSeconds: Int?
    }

    /// Parse one request line. Returns nil for malformed input, a newer
    /// protocol version, a command outside the allowlist, or a command
    /// missing its required fields. Bounds keep a hostile or buggy caller
    /// from making the helper sign unbounded data.
    public static func parse(line: String) -> HelperRequest? {
        guard line.utf8.count <= 65_536,
              let data = line.data(using: .utf8),
              let wire = try? JSONDecoder().decode(Wire.self, from: data),
              wire.v == HelperBridge.version,
              !wire.id.isEmpty, wire.id.count <= 128,
              HelperCommand.isAllowed(wire.command)
        else { return nil }
        if let keyLabel = wire.keyLabel {
            guard !keyLabel.isEmpty, keyLabel.count <= 128,
                  keyLabel.allSatisfy({ $0.isLetter || $0.isNumber || "._-:".contains($0) })
            else { return nil }
        }
        if let ttl = wire.ttlSeconds {
            guard wire.command == "power.hold", (1...3600).contains(ttl) else { return nil }
        }
        switch wire.command {
        case "key.sign":
            guard let payload = wire.payload, !payload.isEmpty,
                  payload.count <= 16_384,
                  Base64URL.decode(payload) != nil
            else { return nil }
            if let reason = wire.reason, reason.count > 200 { return nil }
        case "power.hold", "power.release":
            guard let holdId = wire.holdId, !holdId.isEmpty, holdId.count <= 128
            else { return nil }
            if let reason = wire.reason, reason.count > 200 { return nil }
        default:
            break
        }
        return HelperRequest(id: wire.id, command: wire.command,
                             payloadBase64URL: wire.payload,
                             holdId: wire.holdId, reason: wire.reason,
                             keyLabel: wire.keyLabel, ttlSeconds: wire.ttlSeconds)
    }
}

public struct HelperResponse: Equatable {
    public var id: String
    public var ok: Bool
    public var command: String
    public var error: String?
    // key.* fields
    public var storageClass: StorageClass?
    public var keyAlg: String?
    /// RFC 7638 JWK thumbprint, base64url. Computed by the helper from the
    /// public key; callers and the server recompute, never trust blindly.
    public var thumbprint: String?
    /// Public key as JWK JSON (kty/crv/x/y only; never private material).
    public var publicKeyJWK: String?
    /// ES256 signature, raw r||s (64 bytes), base64url.
    public var signatureBase64URL: String?
    // service.* fields
    public var serviceStatus: ServiceStatus?
    public var signingIdentity: SigningIdentity?
    public var bundleIdentifier: String?
    // power.* fields
    public var activeHolds: Int?
    public var platformStatus: [String: String]?

    public init(id: String, ok: Bool, command: String, error: String? = nil) {
        self.id = id
        self.ok = ok
        self.command = command
        self.error = error
    }

    private struct Wire: Encodable {
        var v: Int
        var id: String
        var ok: Bool
        var command: String
        var error: String?
        var storageClass: String?
        var keyAlg: String?
        var thumbprint: String?
        var publicKeyJWK: String?
        var signature: String?
        var serviceStatus: String?
        var signingIdentity: String?
        var bundleIdentifier: String?
        var activeHolds: Int?
        var platformStatus: [String: String]?
    }

    public func line() -> String? {
        let wire = Wire(
            v: HelperBridge.version, id: id, ok: ok, command: command,
            error: error, storageClass: storageClass?.rawValue,
            keyAlg: keyAlg, thumbprint: thumbprint,
            publicKeyJWK: publicKeyJWK, signature: signatureBase64URL,
            serviceStatus: serviceStatus?.rawValue,
            signingIdentity: signingIdentity?.rawValue,
            bundleIdentifier: bundleIdentifier, activeHolds: activeHolds, platformStatus: platformStatus)
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        guard let data = try? encoder.encode(wire) else { return nil }
        return String(data: data, encoding: .utf8)
    }
}

public enum Base64URL {
    public static func encode(_ data: Data) -> String {
        data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    public static func decode(_ string: String) -> Data? {
        var base64 = string
            .replacingOccurrences(of: "-", with: "+")
            .replacingOccurrences(of: "_", with: "/")
        let remainder = base64.count % 4
        if remainder != 0 {
            base64 += String(repeating: "=", count: 4 - remainder)
        }
        return Data(base64Encoded: base64)
    }
}

/// P-256 public key encoding helpers. Pure functions over the 65-byte
/// uncompressed X9.63 representation (0x04 || x || y) both CryptoKit and
/// SecKey produce.
public enum P256PublicKey {
    public static func jwkJSON(x963Representation: Data) -> String? {
        guard x963Representation.count == 65, x963Representation.first == 0x04
        else { return nil }
        let x = x963Representation.subdata(in: 1..<33)
        let y = x963Representation.subdata(in: 33..<65)
        // Member order is fixed so the JSON is stable for comparison and
        // for the RFC 7638 thumbprint input below.
        return "{\"crv\":\"P-256\",\"kty\":\"EC\",\"x\":\"\(Base64URL.encode(x))\",\"y\":\"\(Base64URL.encode(y))\"}"
    }

    /// RFC 7638 thumbprint input: required members only, lexicographic
    /// order, no whitespace. The executable hashes this with SHA-256 and
    /// base64url-encodes the digest; keeping the canonical string here
    /// makes the contract testable without CryptoKit.
    public static func thumbprintInput(x963Representation: Data) -> String? {
        jwkJSON(x963Representation: x963Representation)
    }
}
