import ApplicationServices
import CoreGraphics
import CoreML
import CryptoKit
import Foundation
import LocalAuthentication
import Metal
import Virtualization

/// Read-only probes. Permission results describe this process only; the
/// interactive app must recheck from the process performing an operation.
enum ApplePlatformStatus {
    static func snapshot() -> [String: String] {
        let context = LAContext()
        var error: NSError?
        let biometric = context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &error)
        var result: [String: String] = [
            "localAuthentication": biometric ? "available" : "unavailable",
            "secureEnclave": SecureEnclave.isAvailable ? "available" : "unavailable",
            "screenCapturePreflight": CGPreflightScreenCaptureAccess() ? "granted" : "not_granted",
            "accessibilityPreflight": AXIsProcessTrusted() ? "granted" : "not_granted",
            "metal": MTLCreateSystemDefaultDevice() == nil ? "unavailable" : "available",
            "virtualizationHardware": VZVirtualMachine.isSupported ? "available" : "unavailable",
            "powerAssertions": "supported",
            "widgetExtension": "not_verified",
            "permissionScope": "rc_helper_process"
        ]
        if biometric {
            switch context.biometryType {
            case .touchID: result["biometry"] = "touch_id"
            case .faceID: result["biometry"] = "face_id"
            default: result["biometry"] = "other"
            }
        }
        if #available(macOS 14.0, *) {
            let devices = MLModel.availableComputeDevices
            result["coreMLCompute"] = devices.isEmpty ? "unavailable" : "available"
            result["coreMLDeviceCount"] = String(devices.count)
        } else {
            result["coreMLCompute"] = "unknown"
        }
        return result
    }
}
