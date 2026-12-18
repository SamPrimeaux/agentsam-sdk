package containerapi

import (
	"fmt"
	"path"
	"regexp"
	"strconv"
	"strings"
)

// Values reach substrate CLIs as argv. None go through a shell, but a value that
// starts with "-" would still be parsed as an option, and a comma inside a
// --mount value would add options. These checks keep every caller-supplied value
// a plain value.
var (
	idRe    = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$`)
	imageRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._/:@+-]{0,254}$`)
	envRe   = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]{0,127}$`)
	labelRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.\-/]{0,127}$`)
	shellRe = regexp.MustCompile(`^[A-Za-z0-9/][A-Za-z0-9._/-]{0,127}$`)
	ipRe    = regexp.MustCompile(`^[0-9a-fA-F:.]{2,45}$`)
)

// LabelManaged marks containers created through this API. It identifies; it never restricts.
const LabelManaged = "agentsam.managed"

func ValidID(id string) error {
	if !idRe.MatchString(id) {
		return fmt.Errorf("invalid container id %q", id)
	}
	return nil
}

func validShell(shell string) error {
	if !shellRe.MatchString(shell) {
		return fmt.Errorf("invalid shell %q", shell)
	}
	return nil
}

func validPathValue(label, p string) error {
	if !path.IsAbs(p) || strings.ContainsAny(p, ",\n\r\x00") {
		return fmt.Errorf("%s must be an absolute path without commas or control characters", label)
	}
	return nil
}

func validPort(label, p string) error {
	n, err := strconv.Atoi(p)
	if err != nil || n < 1 || n > 65535 {
		return fmt.Errorf("%s must be a port number", label)
	}
	return nil
}

// Validate checks a create request before any backend sees it.
func (s CreateSpec) Validate() error {
	if !imageRe.MatchString(s.Image) {
		return fmt.Errorf("invalid image reference %q", s.Image)
	}
	if s.Name != "" {
		if err := ValidID(s.Name); err != nil {
			return err
		}
	}
	if s.CPUs < 0 || s.CPUs > 256 || s.MemoryBytes < 0 {
		return fmt.Errorf("cpus and memoryBytes must be positive")
	}
	if s.WorkingDir != "" {
		if err := validPathValue("workingDir", s.WorkingDir); err != nil {
			return err
		}
	}
	for k, v := range s.Env {
		if !envRe.MatchString(k) || strings.ContainsAny(v, "\n\r\x00") {
			return fmt.Errorf("invalid environment entry %q", k)
		}
	}
	for k, v := range s.Labels {
		if !labelRe.MatchString(k) || k == LabelManaged || strings.ContainsAny(v, "\n\r\x00") {
			return fmt.Errorf("invalid label %q", k)
		}
	}
	for _, m := range s.Mounts {
		if err := validPathValue("mount source", m.Source); err != nil {
			return err
		}
		if err := validPathValue("mount target", m.Target); err != nil {
			return err
		}
	}
	for _, p := range s.Ports {
		if err := validPort("hostPort", p.HostPort); err != nil {
			return err
		}
		if err := validPort("containerPort", p.ContainerPort); err != nil {
			return err
		}
		if p.HostIP != "" && !ipRe.MatchString(p.HostIP) {
			return fmt.Errorf("invalid hostIp %q", p.HostIP)
		}
		if p.Protocol != "" && p.Protocol != "tcp" && p.Protocol != "udp" {
			return fmt.Errorf("protocol must be tcp or udp")
		}
	}
	for _, c := range s.Command {
		if strings.ContainsRune(c, 0) {
			return fmt.Errorf("command contains a NUL byte")
		}
	}
	return nil
}
