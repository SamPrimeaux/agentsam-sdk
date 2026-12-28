import AgentSamRCHelperCore
import CryptoKit
import Foundation
import LocalAuthentication
import Security

/// Device signing key owner.
///
/// Preference order, with explicit reporting at every step:
/// 1. Secure Enclave P-256 (`secure_enclave`): private key is generated
///    in hardware and cannot be exported, even by this process. Only the
///    Enclave `dataRepresentation` blob — encrypted to this device's
///    Enclave and useless anywhere else — is persisted, in the Keychain.
/// 2. Non-exportable Keychain key (`keychain`): a permanent SecKey in the
///    data-protection keychain where entitlements allow, otherwise the
///    legacy keychain. Signing happens through SecKey; the private
///    material is never read back into process memory as bytes.
/// 3. `unavailable`: fail closed. There is deliberately no plaintext-file
///    fallback on Apple platforms and no silent downgrade: a caller that
///    sees `unavailable` must surface it, not work around it.
///
/// Access control: `.privateKeyUsage` so routine background signing does
/// not prompt; user-presence gating for sensitive scopes is a policy
/// decision layered on top, not baked into key creation.
final class KeyStore {
    enum KeyError: Error, CustomStringConvertible {
        case unavailable(String)
        case keychain(OSStatus, String)
        case signing(String)

        var description: String {
            switch self {
            case let .unavailable(reason): return "key_unavailable:\(reason)"
            case let .keychain(status, what): return "keychain_error:\(what):\(status)"
            case let .signing(reason): return "signing_failed:\(reason)"
            }
        }
    }

    struct KeyInfo {
        var storageClass: StorageClass
        var publicKeyX963: Data
    }

    private enum Loaded {
        case enclave(SecureEnclave.P256.Signing.PrivateKey)
        case keychain(SecKey)
    }

    // Per-instance scope: nil label keeps the legacy account/label so an
    // existing default key is preserved; a labeled instance gets its own
    // Enclave blob account and Keychain label, never shared material.
    private func enclaveAccount(_ label: String?) -> String {
        label.map { "enclave-p256-v1:\($0)" } ?? "enclave-p256-v1"
    }
    private func keychainKeyLabel(_ label: String?) -> String {
        label.map { "com.inneranimalmedia.agentsam-rc.device-key.p256-v1.\($0)" }
            ?? "com.inneranimalmedia.agentsam-rc.device-key.p256-v1"
    }
    private var cached: [String: Loaded] = [:]

    /// Keys under this prefix approve actions: Enclave only, and every
    /// signature needs Touch ID (or the login password). No fallback, no cache.
    static let approvalPrefix = "approval"
    private func requiresPresence(_ label: String?) -> Bool {
        label?.hasPrefix(Self.approvalPrefix) ?? false
    }

    // MARK: - Public surface

    func status(label: String? = nil) -> KeyInfo? {
        guard let loaded = try? loadExisting(label: label) else { return nil }
        return try? info(for: loaded)
    }

    /// Return the existing key, or create one in the best available store.
    /// Creation is the enrollment act; callers must already hold
    /// enrollment authority (pairing code / authenticated session). The
    /// helper proves possession by signing, it does not grant authority.
    func ensure(label: String? = nil) throws -> KeyInfo {
        if let loaded = try loadExisting(label: label) {
            return try info(for: loaded)
        }
        let created = try create(label: label)
        if !requiresPresence(label) { cached[label ?? ""] = created }
        return try info(for: created)
    }

    /// ES256 signature (raw r||s) over SHA-256 of `payload`.
    func sign(payload: Data, label: String? = nil, reason: String? = nil) throws -> (signature: Data, info: KeyInfo) {
        if requiresPresence(label) { return try signWithPresence(payload: payload, label: label, reason: reason) }
        guard let loaded = try loadExisting(label: label) else {
            throw KeyError.unavailable("no_key_enrolled")
        }
        let signature: Data
        switch loaded {
        case let .enclave(key):
            do {
                signature = try key.signature(for: payload).rawRepresentation
            } catch {
                throw KeyError.signing(String(describing: error))
            }
        case let .keychain(key):
            var error: Unmanaged<CFError>?
            guard let der = SecKeyCreateSignature(
                key, .ecdsaSignatureMessageX962SHA256, payload as CFData, &error
            ) as Data? else {
                throw KeyError.signing(String(describing: error?.takeRetainedValue()))
            }
            guard let raw = Self.rawSignature(fromDER: der) else {
                throw KeyError.signing("der_signature_unparseable")
            }
            signature = raw
        }
        return (signature, try info(for: loaded))
    }

    private func signWithPresence(payload: Data, label: String?, reason: String?) throws -> (signature: Data, info: KeyInfo) {
        guard let blob = try readEnclaveBlob(label: label) else {
            throw KeyError.unavailable("no_key_enrolled")
        }
        let context = LAContext()
        context.localizedReason = reason ?? "approve an AgentSam action"
        do {
            let key = try SecureEnclave.P256.Signing.PrivateKey(
                dataRepresentation: blob, authenticationContext: context)
            let signature = try key.signature(for: payload).rawRepresentation
            return (signature, try info(for: .enclave(key)))
        } catch {
            throw KeyError.signing(String(describing: error))
        }
    }

    // MARK: - Load / create

    private func loadExisting(label: String? = nil) throws -> Loaded? {
        if let hit = cached[label ?? ""] { return hit }
        if requiresPresence(label) {
            // Reading the public key never prompts; signing goes through
            // signWithPresence with its own authentication context.
            guard let blob = try readEnclaveBlob(label: label) else { return nil }
            return .enclave(try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: blob))
        }
        if let blob = try readEnclaveBlob(label: label) {
            guard SecureEnclave.isAvailable else {
                throw KeyError.unavailable("existing_enclave_key_unavailable")
            }
            do {
                let key = try SecureEnclave.P256.Signing.PrivateKey(
                    dataRepresentation: blob)
                cached[label ?? ""] = .enclave(key)
                return cached[label ?? ""]
            } catch {
                // Blob exists but the Enclave refuses it (identity churn,
                // device migration, corrupted item). Fail closed with the
                // truth instead of silently minting a replacement identity.
                throw KeyError.unavailable("enclave_key_unloadable")
            }
        }
        if let key = try findKeychainKey(label: label) {
            cached[label ?? ""] = .keychain(key)
            return cached[label ?? ""]
        }
        return nil
    }

    private func create(label: String? = nil) throws -> Loaded {
        if requiresPresence(label) {
            guard SecureEnclave.isAvailable else {
                throw KeyError.unavailable("secure_enclave_required")
            }
            let key = try SecureEnclave.P256.Signing.PrivateKey(
                accessControl: try makeAccessControl(flags: [.privateKeyUsage, .userPresence]))
            try storeEnclaveBlob(key.dataRepresentation, label: label)
            return .enclave(key)
        }
        if SecureEnclave.isAvailable {
            do {
                let access = try makeAccessControl()
                let key = try SecureEnclave.P256.Signing.PrivateKey(
                    accessControl: access)
                try storeEnclaveBlob(key.dataRepresentation, label: label)
                return .enclave(key)
            } catch let error as KeyError {
                throw error
            } catch {
                // Enclave present but creation refused (entitlements under
                // ad-hoc signing are the usual cause). Fall through to the
                // Keychain key and report `keychain` honestly; never file.
                FileHandle.standardError.write(Data(
                    "rc-helper: enclave create failed, keychain fallback: \(error)\n".utf8))
            }
        }
        return .keychain(try createKeychainKey(label: label))
    }

    private func info(for loaded: Loaded) throws -> KeyInfo {
        switch loaded {
        case let .enclave(key):
            return KeyInfo(storageClass: .secureEnclave,
                           publicKeyX963: key.publicKey.x963Representation)
        case let .keychain(key):
            guard let pub = SecKeyCopyPublicKey(key),
                  let x963 = SecKeyCopyExternalRepresentation(pub, nil) as Data?
            else { throw KeyError.unavailable("public_key_unreadable") }
            return KeyInfo(storageClass: .keychain, publicKeyX963: x963)
        }
    }

    private func makeAccessControl(flags: SecAccessControlCreateFlags = .privateKeyUsage) throws -> SecAccessControl {
        var error: Unmanaged<CFError>?
        guard let access = SecAccessControlCreateWithFlags(
            nil,
            kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
            flags,
            &error
        ) else {
            throw KeyError.unavailable("access_control_unavailable")
        }
        return access
    }

    // MARK: - Enclave blob persistence (Keychain generic password)

    private func readEnclaveBlob(label: String? = nil) throws -> Data? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: HelperBridge.keychainService,
            kSecAttrAccount as String: enclaveAccount(label),
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess else {
            throw KeyError.keychain(status, "read_enclave_blob")
        }
        guard let data = item as? Data, !data.isEmpty else {
            throw KeyError.unavailable("invalid_enclave_key_reference")
        }
        return data
    }

    private func storeEnclaveBlob(_ blob: Data, label: String? = nil) throws {
        let attributes: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: HelperBridge.keychainService,
            kSecAttrAccount as String: enclaveAccount(label),
            kSecValueData as String: blob,
            kSecAttrAccessible as String:
                kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]
        // Insert only. Concurrent helper instances must never replace an
        // enrolled device identity; duplicate items fail closed.
        let status = SecItemAdd(attributes as CFDictionary, nil)
        guard status == errSecSuccess else {
            throw KeyError.keychain(status, "store_enclave_blob")
        }
    }

    // MARK: - Keychain SecKey fallback

    private func findKeychainKey(label: String? = nil) throws -> SecKey? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassKey,
            kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
            kSecAttrKeyClass as String: kSecAttrKeyClassPrivate,
            kSecAttrLabel as String: keychainKeyLabel(label),
            kSecReturnRef as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let item else {
            throw KeyError.keychain(status, "find_keychain_key")
        }
        // swiftlint:disable:next force_cast
        return (item as! SecKey)
    }

    private func createKeychainKey(label: String? = nil) throws -> SecKey {
        let access = try makeAccessControl()
        let privateAttributes: [String: Any] = [
            kSecAttrIsPermanent as String: true,
            kSecAttrIsExtractable as String: false,
            kSecAttrLabel as String: keychainKeyLabel(label),
            kSecAttrAccessControl as String: access,
        ]
        let attributes: [String: Any] = [
            kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
            kSecAttrKeySizeInBits as String: 256,
            kSecPrivateKeyAttrs as String: privateAttributes,
        ]
        var error: Unmanaged<CFError>?
        guard let key = SecKeyCreateRandomKey(attributes as CFDictionary, &error)
        else {
            throw KeyError.unavailable(
                "keychain_key_create_failed:\(String(describing: error?.takeRetainedValue()))")
        }
        return key
    }

    // MARK: - DER -> raw ECDSA signature

    /// SecKey returns ASN.1 DER; ES256/JWS wants raw r||s, 32 bytes each.
    static func rawSignature(fromDER der: Data) -> Data? {
        let bytes = [UInt8](der)
        var index = 0
        func readLength() -> Int? {
            guard index < bytes.count else { return nil }
            let first = Int(bytes[index]); index += 1
            if first < 0x80 { return first }
            let count = first & 0x7F
            guard count > 0, count <= 2, index + count <= bytes.count else { return nil }
            var value = 0
            for _ in 0..<count { value = (value << 8) | Int(bytes[index]); index += 1 }
            return value
        }
        func readInteger() -> Data? {
            guard index < bytes.count, bytes[index] == 0x02 else { return nil }
            index += 1
            guard let length = readLength(), index + length <= bytes.count else { return nil }
            var value = Data(bytes[index..<(index + length)])
            index += length
            while value.count > 32, value.first == 0 { value.removeFirst() }
            guard value.count <= 32 else { return nil }
            return Data(repeating: 0, count: 32 - value.count) + value
        }
        guard bytes.count >= 2, bytes[0] == 0x30 else { return nil }
        index = 1
        guard readLength() != nil,
              let r = readInteger(), let s = readInteger(),
              index == bytes.count
        else { return nil }
        return r + s
    }
}
