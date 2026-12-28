// Package containerapi implements the canonical container.* runtime operations
// on top of whatever container substrates exist on this machine. Backends are
// substrates (Apple Container, Docker); the operations are the same for both.
package containerapi

import "context"

const (
	ProviderApple  = "apple_container"
	ProviderDocker = "docker"
)

type Mount struct {
	Source   string `json:"source"`
	Target   string `json:"target"`
	ReadOnly bool   `json:"readOnly,omitempty"`
}

type Port struct {
	HostIP        string `json:"hostIp,omitempty"`
	HostPort      string `json:"hostPort"`
	ContainerPort string `json:"containerPort"`
	Protocol      string `json:"protocol,omitempty"`
}

// Container is the provider-neutral view of one container.
type Container struct {
	ID          string            `json:"id"`
	Provider    string            `json:"provider"`
	Image       string            `json:"image"`
	State       string            `json:"state"`
	CPUs        float64           `json:"cpus,omitempty"`
	MemoryBytes int64             `json:"memoryBytes,omitempty"`
	Platform    string            `json:"platform,omitempty"`
	IPAddress   string            `json:"ipAddress,omitempty"`
	ReadOnly    bool              `json:"readOnly,omitempty"`
	CreatedAt   string            `json:"createdAt,omitempty"`
	StartedAt   string            `json:"startedAt,omitempty"`
	Labels      map[string]string `json:"labels,omitempty"`
	Managed     bool              `json:"managed"`
	Mounts      []Mount           `json:"mounts,omitempty"`
	Ports       []Port            `json:"ports,omitempty"`
}

// CreateSpec describes a container. Nothing is mounted, published or forwarded
// unless the caller lists it, and the root filesystem is writable unless
// ReadOnly is set explicitly.
type CreateSpec struct {
	Name        string            `json:"name"`
	Image       string            `json:"image"`
	Command     []string          `json:"command"`
	Env         map[string]string `json:"env"`
	Labels      map[string]string `json:"labels"`
	WorkingDir  string            `json:"workingDir"`
	CPUs        float64           `json:"cpus"`
	MemoryBytes int64             `json:"memoryBytes"`
	Mounts      []Mount           `json:"mounts"`
	Ports       []Port            `json:"ports"`
	ReadOnly    bool              `json:"readOnly"`
	AutoRemove  bool              `json:"autoRemove"`
	Start       *bool             `json:"start"`
	KeepAlive   *bool             `json:"keepAlive"`
}

// Status says whether a substrate can be used right now and, when it cannot,
// exactly why and what the user can do about it.
type Status struct {
	Provider    string `json:"provider"`
	Ready       bool   `json:"ready"`
	State       string `json:"state"` // ready | not_installed | unsupported_host | service_stopped | unreachable
	Version     string `json:"version,omitempty"`
	Detail      string `json:"detail,omitempty"`
	Remediation string `json:"remediation,omitempty"`
	// CanPrepare is true when Prepare can bring the substrate up on request.
	CanPrepare bool `json:"canPrepare"`
}

// Backend is one container substrate.
type Backend interface {
	Provider() string
	Status(ctx context.Context) Status
	// Prepare brings the substrate's own service up. It runs only when the
	// caller explicitly asks; nothing starts services automatically.
	Prepare(ctx context.Context) error
	List(ctx context.Context) ([]Container, error)
	Inspect(ctx context.Context, id string) (Container, error)
	Create(ctx context.Context, spec CreateSpec) (string, error)
	Start(ctx context.Context, id string) error
	Stop(ctx context.Context, id string) error
	Delete(ctx context.Context, id string, force bool) error
	// Logs returns the last tail lines of the container's own output.
	Logs(ctx context.Context, id string, tail int) (string, error)
	// ShellCommand is the argv that opens an interactive shell in a container.
	ShellCommand(id string, shell string) []string
	// ExecCommand is the argv that runs one command in a container, without a TTY.
	ExecCommand(id string, command []string) []string
}
