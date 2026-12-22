package health

import (
	"os"
	"testing"
)

func TestEmbeddedBuildUsesEmbeddedNotEnvironmentMetadata(t *testing.T) {
	oldCommit, oldSource, oldTime, oldPackage, oldVersion := BuildCommit, BuildSource, BuildTime, BuildPackage, BuildVersion
	t.Cleanup(func() {
		BuildCommit, BuildSource, BuildTime, BuildPackage, BuildVersion = oldCommit, oldSource, oldTime, oldPackage, oldVersion
	})
	BuildCommit, BuildSource, BuildTime, BuildPackage, BuildVersion = "commit", "source", "2026-01-01T00:00:00Z", "package", "2.6.21"
	t.Setenv("AGENTSAM_BUILD_COMMIT", "wrong")
	t.Setenv("AGENTSAM_BUILD_SOURCE", "wrong")
	t.Setenv("AGENTSAM_BUILT_AT", "wrong")
	version, build := EmbeddedBuild()
	if version != "2.6.21" || build.Commit != "commit" || build.Source != "source" || build.BuiltAt != "2026-01-01T00:00:00Z" || build.Package != "package" || build.PackageVersion != version || build.Go != GoVersion() {
		t.Fatalf("unexpected embedded build: %s %+v", version, build)
	}
	BuildCommit, BuildSource, BuildTime, BuildPackage, BuildVersion = "", "", "", "", ""
	_, unstamped := EmbeddedBuild()
	if unstamped.BuiltAt != "" || unstamped.Commit != "" || unstamped.Source != "" {
		t.Fatalf("unstamped build invented provenance: %+v", unstamped)
	}
}

func TestSnapshotReportsEmbeddedVersionNotHardcoded(t *testing.T) {
	oldPackage, oldVersion := BuildPackage, BuildVersion
	t.Cleanup(func() { BuildPackage, BuildVersion = oldPackage, oldVersion })
	BuildPackage, BuildVersion = "@inneranimalmedia/agentsam-go-worker", "2.6.19"
	snap := Snapshot("cloudflare")
	if snap.Version != "2.6.19" || snap.Build.Package != BuildPackage || snap.Build.PackageVersion != snap.Version {
		t.Fatalf("snapshot must report stamped provenance: %+v", snap)
	}
	BuildPackage, BuildVersion = "", ""
	for _, key := range []string{"AGENTSAM_BUILD_COMMIT", "AGENTSAM_BUILD_SOURCE", "AGENTSAM_BUILT_AT"} {
		os.Unsetenv(key)
	}
	unstamped := Snapshot("")
	if unstamped.Version == "0.1.0" || unstamped.Version == "" || unstamped.Build.BuiltAt != "" {
		t.Fatalf("unstamped snapshot invented a release: %+v", unstamped)
	}
}
