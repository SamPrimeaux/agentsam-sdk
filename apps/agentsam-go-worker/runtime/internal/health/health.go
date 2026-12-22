package health

import (
	"os"
	"runtime"
	"runtime/debug"
)

const ServiceName = "agentsam-go-worker"
const Version = "0.1.0"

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

func Snapshot(target string) Response {
	if target == "" {
		target = "local"
	}
	return Response{
		OK:      true,
		Service: ServiceName,
		Runtime: "go",
		Version: Version,
		Target:  target,
		Build: BuildInfo{
			Commit:  envOr("AGENTSAM_BUILD_COMMIT", BuildCommit),
			Source:  envOr("AGENTSAM_BUILD_SOURCE", BuildSource),
			BuiltAt: envOr("AGENTSAM_BUILT_AT", BuildTime),
		},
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

// DaemonBuild returns the executable's embedded provenance, never deployment
// environment claims or the time a health request happened to arrive. VCS time
// is the commit timestamp, not the binary build timestamp.
func DaemonBuild() (string, BuildInfo) {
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
