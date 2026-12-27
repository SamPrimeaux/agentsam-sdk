#if os(macOS)
import Foundation
import IOKit.pwr_mgt

/// Opt-in, task-scoped idle-sleep assertion. Never disables system sleep
/// globally and never launches a background caffeinate process.
public final class NativePowerAssertion {
    private var identifier: IOPMAssertionID = 0
    public init(reason: String) throws {
        guard !reason.isEmpty, reason.utf8.count <= 256 else { throw NativeApprovalError.denied }
        let result = IOPMAssertionCreateWithName(kIOPMAssertionTypePreventUserIdleSystemSleep as CFString,
                                                IOPMAssertionLevel(kIOPMAssertionLevelOn),
                                                reason as CFString, &identifier)
        guard result == kIOReturnSuccess else {
            identifier = 0
            throw NSError(domain: NSOSStatusErrorDomain, code: Int(result))
        }
    }
    public func release() {
        guard identifier != 0 else { return }
        IOPMAssertionRelease(identifier)
        identifier = 0
    }
    deinit { release() }
}
#endif
