package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

// The JavaScript CLI and this daemon both read and write machine.json. This test
// pins the shared record (test/fixtures/machine-config.v1.json is also read by
// test/cli/machine-connection.test.mjs) so the two cannot drift silently.
const machineConfigFixture = "../../../../../test/fixtures/machine-config.v1.json"

func TestMachineConfigSharedFixtureIsReadableAndPreservedBySave(t *testing.T) {
	raw, err := os.ReadFile(machineConfigFixture)
	if err != nil {
		t.Fatal(err)
	}
	home := t.TempDir()
	t.Setenv("AGENTSAM_HOME", home)
	path, err := machineConfigPath()
	if err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, raw, 0o600); err != nil {
		t.Fatal(err)
	}

	cfg, err := loadMachineConfig()
	if err != nil {
		t.Fatalf("daemon cannot read the record the CLI writes: %v", err)
	}
	if cfg.Server != "https://studio.example.test" || cfg.ConnectionID != "conn_fixture0001" || cfg.InstanceID != "tinst_fixture0001" || cfg.Credential == "" {
		t.Fatalf("daemon misread the shared fixture: %+v", cfg)
	}

	cfg.Credential = "renewed-credential-not-a-secret"
	if _, err := saveMachineConfig(cfg); err != nil {
		t.Fatal(err)
	}
	saved := map[string]any{}
	data, _ := os.ReadFile(path)
	if err := json.Unmarshal(data, &saved); err != nil {
		t.Fatal(err)
	}
	if saved["credential"] != "renewed-credential-not-a-secret" {
		t.Fatalf("the owned field was not updated: %v", saved["credential"])
	}
	remote, ok := saved["remoteAccess"].(map[string]any)
	if !ok || remote["via"] != "url" || remote["address"] != "https://device.example.test" {
		t.Fatalf("a save by the daemon dropped a field the CLI owns: %v", saved)
	}
	// Every field the CLI requires to accept the record must still be present.
	for _, key := range []string{"server", "credential", "connectionId"} {
		if v, _ := saved[key].(string); v == "" {
			t.Fatalf("saved record is unusable by the CLI: missing %s", key)
		}
	}
	if info, _ := os.Stat(path); info.Mode().Perm()&0o077 != 0 {
		t.Fatalf("machine.json must stay private, mode %v", info.Mode().Perm())
	}
}
