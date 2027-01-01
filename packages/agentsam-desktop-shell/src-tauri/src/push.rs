//! APNs status -- truthful scaffold.
//!
//! Registration is NOT wired yet: the Swift side
//! (`src-tauri/ios/AgentSamPush.swift`) must be added to the generated
//! Xcode project (`gen/apple`, created by `tauri ios init` on a Mac with
//! Xcode), the Push Notifications capability enabled on the App ID
//! `com.inneranimalmedia.agentsam`, and a device-token upload endpoint
//! agreed (no schema exists yet -- do not invent one here).
//! Until then this command reports `not_registered`, never a fake token.

use serde::Serialize;

#[derive(Serialize)]
pub struct ApnsStatus {
    pub state: &'static str,
    pub bundle_id: &'static str,
    pub backend: &'static str,
}

#[tauri::command]
pub fn apns_status() -> ApnsStatus {
    ApnsStatus {
        state: "not_registered",
        bundle_id: "com.inneranimalmedia.agentsam",
        backend: "unbuilt",
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn status_never_claims_registration() {
        let s = super::apns_status();
        assert_eq!(s.state, "not_registered");
        assert_eq!(s.backend, "unbuilt");
    }
}
