package health

import "testing"

func TestDaemonBuildUsesEmbeddedNotEnvironmentMetadata(t *testing.T) {
	oldCommit, oldSource, oldTime, oldPackage, oldVersion := BuildCommit, BuildSource, BuildTime, BuildPackage, BuildVersion
	t.Cleanup(func() {
		BuildCommit, BuildSource, BuildTime, BuildPackage, BuildVersion = oldCommit, oldSource, oldTime, oldPackage, oldVersion
	})
	BuildCommit, BuildSource, BuildTime, BuildPackage, BuildVersion = "commit", "source", "2026-01-01T00:00:00Z", "package", "2.6.21"
	t.Setenv("AGENTSAM_BUILD_COMMIT", "wrong")
	t.Setenv("AGENTSAM_BUILD_SOURCE", "wrong")
	t.Setenv("AGENTSAM_BUILT_AT", "wrong")
	version, build := DaemonBuild()
	if version != "2.6.21" || build.Commit != "commit" || build.Source != "source" || build.BuiltAt != "2026-01-01T00:00:00Z" || build.Package != "package" || build.PackageVersion != version || build.Go != GoVersion() {
		t.Fatalf("unexpected daemon build: %s %+v", version, build)
	}
	BuildCommit, BuildSource, BuildTime, BuildPackage, BuildVersion = "", "", "", "", ""
	_, unstamped := DaemonBuild()
	if unstamped.BuiltAt != "" || unstamped.Commit != "" || unstamped.Source != "" {
		t.Fatalf("unstamped build invented provenance: %+v", unstamped)
	}
}
