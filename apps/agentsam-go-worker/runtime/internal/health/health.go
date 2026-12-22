package health

import (
	"os"
	"runtime"
	"runtime/debug"
)

const ServiceName = "agentsam-go-worker"

// BuildCommit, BuildSource, and BuildTime are populated with -ldflags by
// AgentSam's canonical build path. Environment variables remain explicit
// runtime overrides for controlled environments.
var BuildCommit string
var BuildSource string
var BuildTime string
var BuildPackage string
var BuildVersion string

type BuildInfo struct {
	Go             string `json:"go,omitempty"`
	Package        string `json:"package,omitempty"`
	PackageVersion string `json:"package_version,omitempty"`
	VCSRevision    string `json:"vcs_revision,omitempty"`
	VCSTime        string `json:"vcs_time,omitempty"`
	VCSModified    string `json:"vcs_modified,omitempty"`
	Commit         string `json:"commit,omitempty"`
	Source         string `json:"source,omitempty"`
	BuiltAt        string `json:"built_at,omitempty"`
}

type Response struct {
	OK      bool      `json:"ok"`
	Service string    `json:"service"`
	Runtime string    `json:"runtime"`
	Version string    `json:"version"`
	Target  string    `json:"target"`
	Build   BuildInfo `json:"build"`
}

// Snapshot is the hosted go-worker service health. Version and build facts
// come from the executable's embedded provenance; the hosted deployment may
// still override commit/source/built_at through its environment because it
// owns that deployment identity. The daemon never consumes those overrides
// (see EmbeddedBuild callers in cmd/agentsamd).
func Snapshot(target string) Response {
	if target == "" {
		target = "local"
	}
	version, build := EmbeddedBuild()
	build.Commit = envOr("AGENTSAM_BUILD_COMMIT", build.Commit)
	build.Source = envOr("AGENTSAM_BUILD_SOURCE", build.Source)
	build.BuiltAt = envOr("AGENTSAM_BUILT_AT", build.BuiltAt)
	return Response{
		OK:      true,
		Service: ServiceName,
		Runtime: "go",
		Version: version,
		Target:  target,
		Build:   build,
	}
}

func envOr(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

func GoVersion() string {
	return runtime.Version()
}

// EmbeddedBuild returns the executable's embedded provenance, never deployment
// environment claims or the time a health request happened to arrive. VCS time
// is the commit timestamp, not the binary build timestamp. An unstamped build
// reports "(devel)" and omits unknown facts rather than inventing a release.
func EmbeddedBuild() (string, BuildInfo) {
	version := BuildVersion
	build := BuildInfo{
		Go:             GoVersion(),
		Package:        BuildPackage,
		PackageVersion: BuildVersion,
		Commit:         BuildCommit,
		Source:         BuildSource,
		BuiltAt:        BuildTime,
	}
	if info, ok := debug.ReadBuildInfo(); ok {
		if version == "" && info.Main.Version != "(devel)" {
			version = info.Main.Version
		}
		for _, setting := range info.Settings {
			switch setting.Key {
			case "vcs.revision":
				build.VCSRevision = setting.Value
			case "vcs.time":
				build.VCSTime = setting.Value
			case "vcs.modified":
				build.VCSModified = setting.Value
			}
		}
	}
	if version == "" {
		version = "(devel)"
	}
	return version, build
}
