//! What System Settings > Login Items & Extensions should show for AgentSam,
//! computed from every background service the app owns.
//!
//! The app can run any number of background services. Each one has its own
//! launchd label and shows as its own switch in System Settings:
//! - `smappservice`: a plist bundled in the app, registered with SMAppService
//!   (the RC helper). The helper reports the truth.
//! - `launchd_user_agent`: a plist written to ~/Library/LaunchAgents at runtime
//!   and toggled with launchctl (agentsamd). launchd reports the truth.
//!
//! This module is pure (no OS calls) so the mapping is unit-tested anywhere.
//! A single "Login Items" verdict is only as good as its weakest service.

#![cfg_attr(not(target_os = "macos"), allow(dead_code))]

use crate::rc_helper::ServiceStatus;
use std::sync::Mutex;

/// One service's state as its own authority reports it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ServiceTruth {
    /// Allowed in Login Items and set to run.
    Enabled,
    /// Registered, waiting for the user to switch it on in Login Items.
    NeedsApproval,
    /// The user (or launchd) switched it off.
    Off,
    /// Not set up yet, or no authority could say.
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Verdict {
    Granted,
    NotGranted,
    Unknown,
}

/// launchd user agent (agentsamd): `disabled` is the launchd override a user
/// writes by switching the item off; `starts_at_login` means plist installed,
/// RunAtLoad and not disabled.
pub fn from_launchd(disabled: bool, starts_at_login: bool) -> ServiceTruth {
    if disabled {
        ServiceTruth::Off
    } else if starts_at_login {
        ServiceTruth::Enabled
    } else {
        ServiceTruth::Unknown
    }
}

/// SMAppService status as the helper reported it. A service that was never
/// registered is not denied, it is just not set up.
pub fn from_smappservice(status: Option<ServiceStatus>) -> ServiceTruth {
    match status {
        Some(ServiceStatus::Enabled) => ServiceTruth::Enabled,
        Some(ServiceStatus::RequiresApproval) => ServiceTruth::NeedsApproval,
        Some(ServiceStatus::NotRegistered)
        | Some(ServiceStatus::NotFound)
        | Some(ServiceStatus::Unavailable)
        | None => ServiceTruth::Unknown,
    }
}

/// Any service that is off or waiting for approval makes the whole thing
/// "not granted" (the user has something to fix). All enabled is granted.
/// Anything else, including no services at all, is unknown: never a guess.
pub fn aggregate(truths: &[ServiceTruth]) -> Verdict {
    if truths
        .iter()
        .any(|t| matches!(t, ServiceTruth::Off | ServiceTruth::NeedsApproval))
    {
        Verdict::NotGranted
    } else if !truths.is_empty() && truths.iter().all(|t| *t == ServiceTruth::Enabled) {
        Verdict::Granted
    } else {
        Verdict::Unknown
    }
}

// The RC helper is a separate process that is slow to ask, so the last answer
// it gave is remembered for synchronous readers such as the native menu.
static SMAPPSERVICE: Mutex<Option<ServiceTruth>> = Mutex::new(None);

pub fn remember_smappservice(truth: ServiceTruth) {
    if let Ok(mut slot) = SMAPPSERVICE.lock() {
        *slot = Some(truth);
    }
}

pub fn remembered_smappservice() -> Option<ServiceTruth> {
    SMAPPSERVICE.lock().ok().and_then(|slot| *slot)
}

#[cfg(test)]
mod tests {
    use super::*;
    use ServiceTruth::*;

    #[test]
    fn launchd_override_wins_over_a_plist_that_says_run_at_load() {
        assert_eq!(from_launchd(true, false), Off);
        assert_eq!(from_launchd(true, true), Off);
        assert_eq!(from_launchd(false, true), Enabled);
        assert_eq!(from_launchd(false, false), Unknown);
    }

    #[test]
    fn smappservice_statuses_map_without_overclaiming() {
        assert_eq!(from_smappservice(Some(ServiceStatus::Enabled)), Enabled);
        assert_eq!(from_smappservice(Some(ServiceStatus::RequiresApproval)), NeedsApproval);
        for status in [ServiceStatus::NotRegistered, ServiceStatus::NotFound, ServiceStatus::Unavailable] {
            assert_eq!(from_smappservice(Some(status)), Unknown);
        }
        assert_eq!(from_smappservice(None), Unknown);
    }

    #[test]
    fn verdict_is_only_as_good_as_the_weakest_service() {
        assert_eq!(aggregate(&[Enabled, Enabled]), Verdict::Granted);
        assert_eq!(aggregate(&[Enabled, NeedsApproval]), Verdict::NotGranted);
        assert_eq!(aggregate(&[Off, Enabled]), Verdict::NotGranted);
        assert_eq!(aggregate(&[Enabled, Unknown]), Verdict::Unknown);
        assert_eq!(aggregate(&[Unknown]), Verdict::Unknown);
        assert_eq!(aggregate(&[]), Verdict::Unknown);
    }

    #[test]
    fn remembered_helper_truth_round_trips() {
        remember_smappservice(NeedsApproval);
        assert_eq!(remembered_smappservice(), Some(NeedsApproval));
        remember_smappservice(Enabled);
        assert_eq!(remembered_smappservice(), Some(Enabled));
    }
}
