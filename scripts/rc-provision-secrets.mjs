#!/usr/bin/env node
// Deprecated. Issuer keys are managed by the existing deployment vault.
// Do not overwrite Worker secrets or rotate keys on plugin installation.
console.error('RC-specific secret provisioning is retired. Configure the issuer key-store adapter in the deployment manifest. Rotation requires the trusted issuer key manager and an explicit expected active kid.');
process.exitCode = 2;
