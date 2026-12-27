#if os(macOS)
import Foundation
import Virtualization

public enum GuestConfigurationError: Error, LocalizedError {
    case unsupported, invalidResource, invalidLimits, alreadyRunning
    public var errorDescription: String? {
        switch self {
        case .unsupported: return "Virtualization is unavailable on this Mac."
        case .invalidResource: return "Select a local guest kernel and a valid disk image."
        case .invalidLimits: return "Guest CPU or memory exceeds the configured limits."
        case .alreadyRunning: return "An isolated guest is already running."
        }
    }
}
/// Explicit Linux guest: no host mounts, network interfaces or clipboard.
/// The disk is read-only unless caller deliberately requests write access.
public struct IsolatedGuestConfiguration: Sendable {
    public let kernel: URL
    public let disk: URL
    public let initrd: URL?
    public let cpuCount: Int
    public let memoryMiB: Int
    public let readOnly: Bool
    public init(kernel: URL, disk: URL, initrd: URL? = nil, cpuCount: Int = 2, memoryMiB: Int = 1024, readOnly: Bool = true) {
        self.kernel = kernel; self.disk = disk; self.initrd = initrd
        self.cpuCount = cpuCount; self.memoryMiB = memoryMiB; self.readOnly = readOnly
    }
    public func makeValidated() throws -> VZVirtualMachineConfiguration {
        guard VZVirtualMachine.isSupported else { throw GuestConfigurationError.unsupported }
        guard (1...min(4, VZVirtualMachineConfiguration.maximumAllowedCPUCount)).contains(cpuCount),
              (512...4096).contains(memoryMiB),
              UInt64(memoryMiB) * 1024 * 1024 <= VZVirtualMachineConfiguration.maximumAllowedMemorySize
        else { throw GuestConfigurationError.invalidLimits }
        for url in [kernel, disk] + (initrd.map { [$0] } ?? []) {
            var isDirectory: ObjCBool = false
            guard url.isFileURL, FileManager.default.fileExists(atPath: url.path, isDirectory: &isDirectory), !isDirectory.boolValue
            else { throw GuestConfigurationError.invalidResource }
        }
        guard kernel.standardizedFileURL != disk.standardizedFileURL else { throw GuestConfigurationError.invalidResource }
        let configuration = VZVirtualMachineConfiguration()
        configuration.cpuCount = cpuCount
        configuration.memorySize = UInt64(memoryMiB) * 1024 * 1024
        let boot = VZLinuxBootLoader(kernelURL: kernel)
        boot.initialRamdiskURL = initrd
        boot.commandLine = "root=/dev/vda \(readOnly ? "ro" : "rw")"
        configuration.bootLoader = boot
        let attachment = try VZDiskImageStorageDeviceAttachment(url: disk, readOnly: readOnly)
        configuration.storageDevices = [VZVirtioBlockDeviceConfiguration(attachment: attachment)]
        configuration.entropyDevices = [VZVirtioEntropyDeviceConfiguration()]
        try configuration.validate()
        return configuration
    }
}

@MainActor
public final class IsolatedGuestRuntime {
    private var machine: VZVirtualMachine?
    public init() {}
    public var state: VZVirtualMachine.State? { machine?.state }
    public func start(_ input: IsolatedGuestConfiguration) async throws {
        guard machine == nil else { throw GuestConfigurationError.alreadyRunning }
        let instance = VZVirtualMachine(configuration: try input.makeValidated())
        machine = instance
        do { try await instance.start() } catch { machine = nil; throw error }
    }
    public func stop() async throws {
        guard let instance = machine else { return }
        if instance.state != .stopped { try await instance.stop() }
        machine = nil
    }
}
#endif
