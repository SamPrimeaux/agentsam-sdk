# Tunnels and Workers VPC — operator inventory

Canonical record of the operator (Sam/InnerAnimalMedia) Cloudflare tunnel
fabric, verified from the Cloudflare dashboard 2026-12-23. This is
**operator infrastructure**, not a user123 product surface: user123 compute
is the per-account Sandbox lane plus agentsamd on their own machine. These
tunnels are also registered in production D1 `agentsam_service_registry`
(`cloudflare-tunnel-inneranimalmedia`, `cloudflare-tunnel-samsmac`,
`iam-vpc`) and on the matching `terminal_connections` rows, so the platform
can see them instead of them existing only in the dashboard. No tunnel
tokens or IP addresses belong in this file or the registry.

## The two tunnels

### `inneranimalmedia` — platform VM tunnel

- Connector host: `iam-tunnel` (Linux x86_64 VM, GCP Compute Engine),
  tunnel healthy, up about a month at verification.
- Routes:
  - `terminal.inneranimalmedia.com` → `http://127.0.0.1:3099` (published application)
  - `sandboxterminal.inneranimalmedia.com` → `http://127.0.0.1:3099` (published application, duplicate of the above)
  - `0.0.0.0/0` private CIDR route
  - `iam-vpc` Workers VPC service → `localhost:3099`
- D1: instance `tinst_iam_tunnel`, connection `conn_gcp_iam_tunnel`
  (`execos_legacy`, `direct_https`, endpoint
  `https://terminal.inneranimalmedia.com`, `platform_bridge` auth).
- Port 3099 is the ExecOS-side service on the VM. It is **not** agentsamd
  (18765) and not the iMac.

### `samsmac` — personal iMac tunnel

- Connector host: `Sams-iMac.local` (macOS arm64), tunnel healthy,
  2 replicas at verification.
- Routes:
  - `localpty.inneranimalmedia.com` → `http://127.0.0.1:18765` (agentsamd)
  - `ssh.inneranimalmedia.com` → `ssh://localhost:22`
- D1: instance `tinst_sams_imac`, active connection
  `conn_5ay6xlx9yyvlp3ah` (`agentsamd`, `direct_https`, endpoint
  `https://localpty.inneranimalmedia.com`, connection-token auth).
  The older `conn_mac_local` (`execos_legacy`) row is superseded/inactive.

## `iam-vpc` Workers VPC service / `PTY_SERVICE` binding

- Workers VPC HTTP service `iam-vpc`
  (service_id `019db639-7c70-7071-8ef3-32ec0392a9ff`, created 2026-04-22),
  host `localhost`, port HTTP 3099, over tunnel `inneranimalmedia`.
- Bound as `PTY_SERVICE` in `agentsam-sdk` (and also bound in the
  `inneranimalmedia` Worker).
- **Naming truth:** despite the binding name, this reaches the platform
  VM's 3099 service, not a PTY daemon and not Sam's iMac. For a Workers VPC
  *Service* binding the destination is pinned by the service configuration;
  the host/port in the `fetch()` URL do not reroute it. Code must not probe
  it expecting `implementation: "agentsamd"` (that was the old
  `bindingHealth` bug: dashboard healthy, app unreachable, both "true"
  about different things).
- Nothing in product code executes through `PTY_SERVICE` today; it is a
  declared private transport to the VM service. Preserve the binding;
  do not advertise it as verified health.

## Known risks / operator decisions (not yet applied)

1. **Access policies unverified.** Published application routes are public
   DNS names to shell-equivalent services unless a Cloudflare Access
   application fronts them. Verify Access (deny-by-default, Sam only, MFA)
   on `terminal`, `sandboxterminal`, `localpty`, and `ssh` hostnames.
2. **Duplicate 3099 hostname.** `sandboxterminal` duplicates `terminal`;
   two public names to one terminal doubles attack surface and invites the
   "protected one, forgot the other" Access bypass. Pick one canonical
   name and delete the other route/DNS.
3. **`0.0.0.0/0` private CIDR** advertises every IPv4 address through the
   VM connector to the Zero Trust world. The VPC service and published
   hostnames do not need it. Delete it or narrow to a `/32` unless a real
   WARP-to-private-IP workflow needs it.
4. **Three doors to the VM** (`EXECOS` service binding, `PTY_SERVICE` VPC,
   public terminal hostnames) with no single owner. ExecOS keeps today's
   jobs; new customer compute goes to Sandbox, new local capability to
   agentsamd, authority decisions to asrust when imported. Shrink to one
   owned VM door as parity allows.
5. Confirm iMac sshd is key-only and the 3099 service authenticates
   callers itself rather than trusting the tunnel.

Tunnel config changes are operator decisions; code/docs/registry alignment
does not change Cloudflare tunnel configuration.
