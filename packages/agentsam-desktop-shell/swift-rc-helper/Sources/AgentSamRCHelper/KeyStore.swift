import AgentSamRCHelperCore
import CryptoKit
import Foundation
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

    private let enclaveAccount = "enclave-p256-v1"
    private let keychainKeyLabel = "com.inneranimalmedia.agentsam-rc.device-key.p256-v1"
    private var cached: Loaded?

    // MARK: - Public surface

    func status() -> KeyInfo? {
        guard let loaded = try? loadExisting() else { return nil }
        return try? info(for: loaded)
    }

    /// Return the existing key, or create one in the best available store.
    /// Creation is the enrollment act; callers must already hold
    /// enrollment authority (pairing code / authenticated session). The
    /// helper proves possession by signing, it does not grant authority.
    func ensure() throws -> KeyInfo {
        if let loaded = try loadExisting() {
            return try info(for: loaded)
        }
        let created = try create()
        cached = created
        return try info(for: created)
    }

    /// ES256 signature (raw r||s) over SHA-256 of `payload`.
    func sign(payload: Data) throws -> (signature: Data, info: KeyInfo) {
        guard let loaded = try loadExisting() else {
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

    // MARK: - Load / create

    private func loadExisting() throws -> Loaded? {
        if let cached { return cached }
        if SecureEnclave.isAvailable, let blob = try readEnclaveBlob() {
            do {
                let key = try SecureEnclave.P256.Signing.PrivateKey(
                    dataRepresentation: blob)
                cached = .enclave(key)
                return cached
            } catch {
                // Blob exists but the Enclave refuses it (identity churn,
                // device migration, corrupted item). Fail closed with the
                // truth instead of silently minting a replacement identity.
                throw KeyError.unavailable("enclave_key_unloadable")
            }
        }
        if let key = try findKeychainKey() {
            cached = .keychain(key)
            return cached
        }
        return nil
    }

    private func create() throws -> Loaded {
        if SecureEnclave.isAvailable {
            do {
                let access = try makeAccessControl()
                let key = try SecureEnclave.P256.Signing.PrivateKey(
                    accessControl: access)
                try storeEnclaveBlob(key.dataRepresentation)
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
        return .keychain(try createKeychainKey())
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

    private func makeAccessControl() throws -> SecAccessControl {
        var error: Unmanaged<CFError>?
        guard let access = SecAccessControlCreateWithFlags(
            nil,
            kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
            .privateKeyUsage,
            &error
        ) else {
            throw KeyError.unavailable("access_control_unavailable")
        }
        return access
    }

    // MARK: - Enclave blob persistence (Keychain generic password)

    private func readEnclaveBlob() throws -> Data? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: HelperBridge.keychainService,
            kSecAttrAccount as String: enclaveAccount,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess else {
            throw KeyError.keychain(status, "read_enclave_blob")
        }
        return item as? Data
    }

    private func storeEnclaveBlob(_ blob: Data) throws {
        let attributes: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: HelperBridge.keychainService,
            kSecAttrAccount as String: enclaveAccount,
            kSecValueData as String: blob,
            kSecAttrAccessible as String:
                kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]
        // Replace any prior blob atomically enough for a single-owner
        // helper: delete-then-add under the helper's serial IPC loop.
        SecItemDelete(attributes as CFDictionary)
        let status = SecItemAdd(attributes as CFDictionary, nil)
        guard status == errSecSuccess else {
            throw KeyError.keychain(status, "store_enclave_blob")
        }
    }

    // MARK: - Keychain SecKey fallback

    private func findKeychainKey() throws -> SecKey? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassKey,
            kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
            kSecAttrKeyClass as String: kSecAttrKeyClassPrivate,
            kSecAttrLabel as String: keychainKeyLabel,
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

    private func createKeychainKey() throws -> SecKey {
        let access = try makeAccessControl()
        let privateAttributes: [String: Any] = [
            kSecAttrIsPermanent as String: true,
            kSecAttrLabel as String: keychainKeyLabel,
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
