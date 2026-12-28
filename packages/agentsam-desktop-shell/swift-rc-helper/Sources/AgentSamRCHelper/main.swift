import AgentSamRCHelperCore
import CryptoKit
import Foundation

// AgentSam RC native helper: JSON-lines IPC on stdin/stdout, one request
// per line, one response per line, correlated by `id`. Serial by design:
// a single owner for the device key, service registration, and power
// assertions means no concurrent key creation and no assertion leaks.
// Diagnostics go to stderr; stdout is protocol only.
//
// The helper authenticates nothing by itself. It proves possession of
// the enrolled device key by signing caller-supplied bytes; whether the
// caller may enroll, mint, or revoke is decided by the daemon/server
// authorization chain, never by this process.

let keyStore = KeyStore()
let power = PowerAssertions()

func thumbprint(for info: KeyStore.KeyInfo) -> String? {
    guard let input = P256PublicKey.thumbprintInput(
        x963Representation: info.publicKeyX963) else { return nil }
    let digest = SHA256.hash(data: Data(input.utf8))
    return Base64URL.encode(Data(digest))
}

func fillKeyFields(_ response: inout HelperResponse, info: KeyStore.KeyInfo) {
    response.storageClass = info.storageClass
    response.keyAlg = "ES256"
    response.thumbprint = thumbprint(for: info)
    response.publicKeyJWK = P256PublicKey.jwkJSON(
        x963Representation: info.publicKeyX963)
}

func handle(_ request: HelperRequest) -> HelperResponse {
    var response = HelperResponse(id: request.id, ok: true,
                                  command: request.command)
    do {
        switch request.command {
        case "key.ensure":
            fillKeyFields(&response, info: try keyStore.ensure(label: request.keyLabel))
        case "key.status":
            if let info = keyStore.status(label: request.keyLabel) {
                fillKeyFields(&response, info: info)
            } else {
                response.storageClass = .unavailable
                response.keyAlg = "ES256"
            }
        case "key.sign":
            guard let payloadText = request.payloadBase64URL,
                  let payload = Base64URL.decode(payloadText) else {
                throw HelperFailure("invalid_payload")
            }
            let (signature, info) = try keyStore.sign(
                payload: payload, label: request.keyLabel, reason: request.reason)
            fillKeyFields(&response, info: info)
            response.signatureBase64URL = Base64URL.encode(signature)
        case "service.register":
            response.serviceStatus = try ServiceLifecycle.register()
            response.signingIdentity = ServiceLifecycle.signingIdentity()
            response.bundleIdentifier = Bundle.main.bundleIdentifier
        case "service.status":
            response.serviceStatus = ServiceLifecycle.status()
            response.signingIdentity = ServiceLifecycle.signingIdentity()
            response.bundleIdentifier = Bundle.main.bundleIdentifier
        case "service.unregister":
            response.serviceStatus = try ServiceLifecycle.unregister()
            response.signingIdentity = ServiceLifecycle.signingIdentity()
            response.bundleIdentifier = Bundle.main.bundleIdentifier
        case "platform.status":
            response.platformStatus = ApplePlatformStatus.snapshot()
        case "power.hold":
            response.activeHolds = try power.hold(
                id: request.holdId ?? "", reason: request.reason, ttlSeconds: request.ttlSeconds ?? 900)
        case "power.release":
            response.activeHolds = power.release(id: request.holdId ?? "")
        default:
            // Unreachable: parse() enforces the allowlist. Fail closed.
            throw HelperFailure("command_not_allowed")
        }
    } catch {
        response.ok = false
        response.error = String(describing: error)
        if request.command.hasPrefix("key.") {
            response.storageClass = keyStore.status(label: request.keyLabel)?.storageClass ?? .unavailable
        }
        if request.command.hasPrefix("service.") {
            response.serviceStatus = ServiceLifecycle.status()
            response.signingIdentity = ServiceLifecycle.signingIdentity()
        }
    }
    return response
}

// Ready line so a supervising daemon can distinguish "helper up" from a
// hung spawn without issuing a command. Not a response; no `id`.
let ready: [String: Any] = [
    "v": HelperBridge.version,
    "type": "ready",
    "serviceLabel": HelperBridge.serviceLabel,
    "signingIdentity": ServiceLifecycle.signingIdentity().rawValue,
    "bundleIdentifier": Bundle.main.bundleIdentifier ?? NSNull(),
]
if let data = try? JSONSerialization.data(
    withJSONObject: ready, options: [.sortedKeys]),
   let line = String(data: data, encoding: .utf8) {
    print(line)
    fflush(stdout)
}

while let line = readLine(strippingNewline: true) {
    if line.isEmpty { continue }
    guard let request = HelperRequest.parse(line: line) else {
        // Malformed or non-allowlisted input gets a protocol error with no
        // id correlation rather than silence; the loop keeps running.
        let error: [String: Any] = [
            "v": HelperBridge.version, "ok": false,
            "error": "invalid_request",
        ]
        if let data = try? JSONSerialization.data(
            withJSONObject: error, options: [.sortedKeys]),
           let text = String(data: data, encoding: .utf8) {
            print(text)
            fflush(stdout)
        }
        continue
    }
    if let text = handle(request).line() {
        print(text)
        fflush(stdout)
    }
}

power.releaseAll()
