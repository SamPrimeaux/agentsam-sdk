#!/usr/bin/env python3
"""Read-only live macOS diagnostic; samples the installed AgentSam, not a build."""
import argparse
import ctypes
import datetime as dt
import hashlib
import json
import os
import pathlib
import plistlib
import re
import statistics
import subprocess
import sys
import time

ROOT = pathlib.Path(__file__).resolve().parents[2]
FLOW = ROOT / ".agentsam/workflows/desktop-process-footprint.json"
MANIFEST = ROOT / "packages/agentsam-desktop-shell/manifests/local-studio.json"
FILES = ("provenance.json", "samples.jsonl", "summary.json")


def sha(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def write_json(path, data):
    path.write_text(json.dumps(data, indent=2, allow_nan=False) + "\n")


def read_flow():
    f = json.loads(FLOW.read_text())
    required = [
        ("identify", "identify-installed-app", []),
        ("sample", "sample-attributed-processes", ["identify"]),
        ("summarize", "summarize-observed-footprint", ["sample"]),
        ("evidence", "hash-local-evidence", ["summarize"]),
    ]
    if (f["schema"] != "agentsam.local.diagnostic.workflow.v1"
            or f["workflow_key"] != "desktop-process-footprint"
            or f["runtime"] != "local" or f["platform"] != "darwin"
            or [(s["id"], s["operation"], s.get("depends_on", [])) for s in f["steps"]] != required):
        raise ValueError("invalid desktop diagnostic workflow")
    return f


def shell(args, timeout=4):
    return subprocess.run(args, capture_output=True, text=True, timeout=timeout,
                          env={"PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "LANG": "C", "LC_ALL": "C"})


def process_table(uid):
    result = shell(["/bin/ps", "-ww", "-axo", "pid=,ppid=,uid=,rss=,comm="])
    if result.returncode:
        raise RuntimeError("ps failed")
    rows = {}
    for line in result.stdout.splitlines():
        fields = line.strip().split(None, 4)
        if len(fields) == 5:
            p, parent, owner, rss, exe = fields
            if int(owner) == uid:
                rows[int(p)] = dict(pid=int(p), ppid=int(parent), rss_bytes=int(rss)*1024,
                                    exe=exe)
    return rows


# Darwin SDK sys/resource.h rusage_info_v2, using the public proc_pid_rusage API.
# Only own CPU counters are counted; the child counters would double-count.
class RUsageV2(ctypes.Structure):
    _fields_ = [("uuid", ctypes.c_ubyte * 16)] + [
        (name, ctypes.c_uint64) for name in (
            "user_time", "system_time", "pkg_idle_wkups", "interrupt_wkups", "pageins",
            "wired_size", "resident_size", "phys_footprint", "proc_start_abstime",
            "proc_exit_abstime", "child_user_time", "child_system_time",
            "child_pkg_idle_wkups", "child_interrupt_wkups", "child_pageins",
            "child_elapsed_abstime", "diskio_bytesread", "diskio_byteswritten")
    ]


class MacMetrics:
    def __init__(self):
        lib = ctypes.CDLL("/usr/lib/libSystem.B.dylib", use_errno=True)
        self.rusage = lib.proc_pid_rusage
        self.rusage.argtypes = [ctypes.c_int, ctypes.c_int, ctypes.c_void_p]
        self.rusage.restype = ctypes.c_int
        # Optional, non-public macOS attribution API. If unavailable, never infer
        # WebKit ownership from its name: report unassigned candidates instead.
        self.responsibility = getattr(lib, "responsibility_get_pid_responsible_for_pid", None)
        if self.responsibility:
            self.responsibility.argtypes = [ctypes.c_int]
            self.responsibility.restype = ctypes.c_int

    def responsible(self, pid):
        if self.responsibility:
            result = self.responsibility(pid)
            return result if result > 0 else None
        return None

    def measure(self, pid):
        data = RUsageV2()
        if self.rusage(pid, 2, ctypes.byref(data)) or not data.proc_start_abstime:
            return None
        return dict(start_abstime=data.proc_start_abstime,
                    cpu_ns=data.user_time + data.system_time,
                    physical_footprint_bytes=data.phys_footprint,
                    disk_read_bytes=data.diskio_bytesread,
                    disk_write_bytes=data.diskio_byteswritten)


def service_roots(services, uid, rows):
    roots, observations = {}, []
    for service in services:
        label, sidecar = service["label"], service["sidecar"]
        # Query only declared service labels; discard raw launchctl output, which
        # may contain environment values. Never collect command arguments.
        found = None
        state = "not_found_or_unavailable"
        for domain in ("gui", "user"):
            try:
                result = shell(["/bin/launchctl", "print", f"{domain}/{uid}/{label}"], timeout=2)
            except subprocess.TimeoutExpired:
                state = "probe_timeout"
                continue
            if result.returncode:
                continue
            match = re.search(r"^\tpid = (\d+)\s*$", result.stdout, re.M)
            if not match:
                state = "registered_without_running_pid"
                continue
            pid = int(match.group(1))
            if pid not in rows or pathlib.Path(rows[pid]["exe"]).name != sidecar:
                state = "pid_or_executable_unverified"
                continue
            found, state = pid, "verified"
            break
        if found is not None:
            roots[found] = label
        observations.append(dict(label=label, pid=found, status=state))
    return roots, observations


def is_webkit(exe):
    return "/WebKit.framework/" in exe and pathlib.Path(exe).name.startswith("com.apple.WebKit.")


def classify(rows, root_pid, bundle, services, responsible, exclude=()):
    """Return disjoint process attribution, using evidence, not process-name guesses."""
    excluded = set(exclude)
    # Exclude sampler children; they are instrumentation, not workload.
    while True:
        more = {p for p, r in rows.items() if r["ppid"] in excluded}
        if more <= excluded:
            break
        excluded |= more
    selected = {root_pid: ("desktop", "exact_installed_executable")}
    for pid, label in services.items():
        if pid != root_pid and pid not in excluded:
            selected[pid] = ("background-service", "launchd:" + label)
    for pid, row in rows.items():
        if pid not in selected and pid not in excluded and row["exe"].startswith(bundle + "/Contents/"):
            selected[pid] = ("bundled-helper", "exact_bundle_path")
    while True:
        changes = {}
        for pid, row in rows.items():
            if pid in selected or pid in excluded:
                continue
            if row["ppid"] in selected:
                changes[pid] = ("descendant", "parent:" + str(row["ppid"]))
            elif responsible.get(pid) in selected:
                changes[pid] = ("responsible-worker", "responsible:" + str(responsible[pid]))
        if not changes:
            break
        selected.update(changes)

    results = {}
    for pid, (group, reason) in selected.items():
        exe = rows[pid]["exe"]
        name = pathlib.Path(exe).name
        role = ("webkit" if is_webkit(exe) else "swift" if "swift-island" in name
                else "node" if name == "node" else "daemon" if name.startswith("agentsamd")
                else "rc-helper" if name == "agentsam-rc-helper" else group)
        results[pid] = (group, role, reason)
    return results


def sample(rows, selected, metrics, services, responsible, timestamp, elapsed):
    records = []
    for pid, (group, role, reason) in sorted(selected.items()):
        row = rows[pid]
        measurement = metrics.measure(pid)
        records.append(dict(pid=pid, ppid=row["ppid"], executable=pathlib.Path(row["exe"]).name,
                            group=group, role=role, attribution=reason,
                            responsible_pid=responsible.get(pid), rss_bytes=row["rss_bytes"],
                            counters=measurement))
    unassigned = sum(is_webkit(r["exe"]) and p not in selected for p, r in rows.items())
    return dict(timestamp=timestamp, elapsed_seconds=elapsed, processes=records,
                services=services, unassigned_same_user_webkit_count=unassigned)


def add_interval(current, previous):
    records = current["processes"]
    measured = [p for p in records if p["counters"] is not None]
    totals = dict(process_count=len(records), measured_count=len(measured),
                  rss_sum_bytes=sum(p["rss_bytes"] for p in records),
                  physical_footprint_sum_bytes=sum(p["counters"]["physical_footprint_bytes"]
                                                    for p in measured) if measured else None)
    prev = {(p["pid"], p["counters"]["start_abstime"]): p["counters"]
            for p in previous["processes"] if p["counters"] is not None} if previous else {}
    delta = current["elapsed_seconds"] - previous["elapsed_seconds"] if previous else 0
    matching, cpu, reads, writes = 0, 0, 0, 0
    for p in measured:
        c = p["counters"]
        old = prev.get((p["pid"], c["start_abstime"]))
        if old is None or delta <= 0:
            continue
        if any(c[k] < old[k] for k in ("cpu_ns", "disk_read_bytes", "disk_write_bytes")):
            continue
        matching += 1
        cpu += c["cpu_ns"] - old["cpu_ns"]
        reads += c["disk_read_bytes"] - old["disk_read_bytes"]
        writes += c["disk_write_bytes"] - old["disk_write_bytes"]
        p["interval_cpu_percent_one_core"] = 100 * (c["cpu_ns"] - old["cpu_ns"]) / (delta * 1e9)
    totals.update(interval_seconds=delta if previous else None,
                  matched_process_count=matching, cpu_delta_ns=cpu if matching else None,
                  cpu_percent_one_core=100*cpu/(delta*1e9) if matching else None,
                  disk_read_delta_bytes=reads if matching else None,
                  disk_write_delta_bytes=writes if matching else None,
                  complete_interval=bool(previous and matching == len(records) == len(previous["processes"])))
    current["totals"] = totals
    return current


def summarize(samples, termination, duration):
    totals = [s["totals"] for s in samples]
    observed = [t for t in totals if t["cpu_delta_ns"] is not None]
    mem = [t["physical_footprint_sum_bytes"] for t in totals if t["physical_footprint_sum_bytes"] is not None]
    span = sum(t["interval_seconds"] for t in observed)
    role_peaks = {}
    for s in samples:
        roles = {}
        for p in s["processes"]:
            if p["counters"] is not None:
                roles[p["role"]] = roles.get(p["role"], 0) + p["counters"]["physical_footprint_bytes"]
        for role, size in roles.items():
            role_peaks[role] = max(role_peaks.get(role, 0), size)
    return dict(status="observed" if termination == "completed" and len(samples) > 1 else "partial",
                termination=termination, samples=len(samples), requested_duration_seconds=duration,
                observed_duration_seconds=samples[-1]["elapsed_seconds"] if samples else 0,
                peak_process_count=max((t["process_count"] for t in totals), default=0),
                peak_rss_sum_bytes=max((t["rss_sum_bytes"] for t in totals), default=0),
                peak_physical_footprint_sum_bytes=max(mem) if mem else None,
                average_physical_footprint_sum_bytes=round(statistics.mean(mem)) if mem else None,
                peak_physical_footprint_by_role_bytes=role_peaks,
                average_cpu_percent_one_core=100*sum(t["cpu_delta_ns"] for t in observed)/(span*1e9) if span else None,
                peak_cpu_percent_one_core=max((t["cpu_percent_one_core"] for t in observed), default=None),
                observed_disk_read_bytes=sum(t["disk_read_delta_bytes"] for t in observed) if observed else None,
                observed_disk_write_bytes=sum(t["disk_write_delta_bytes"] for t in observed) if observed else None,
                samples_with_all_memory_counters=sum(t["measured_count"] == t["process_count"] for t in totals),
                complete_cpu_intervals=sum(t["complete_interval"] for t in totals),
                measured_cpu_intervals=len(observed),
                max_unassigned_same_user_webkit_count=max((s["unassigned_same_user_webkit_count"] for s in samples), default=0),
                limitations=["Sampled lower bound: short-lived or unobserved processes can be missed.",
                    "Sum of per-process physical footprints is not unique system memory; RSS can double-count shared pages.",
                    "CPU is normalized to one logical core (100% is one fully used core); counter deltas omit unmatched process identities.",
                    "Shared declared daemon service usage may include other AgentSam work.",
                    "No GPU utilization, power, network byte or whole-machine attribution is inferred; use Instruments for those.",
                    "Local diagnostic, not signed attestation or release/merge authority."])


def run(flow, args):
    if sys.platform != "darwin":
        raise RuntimeError("macOS required")
    duration = args.duration if args.duration is not None else flow["duration_seconds"]
    interval = args.interval if args.interval is not None else flow["interval_seconds"]
    if not (2 <= duration <= 3600 and 0.5 <= interval <= 10 and interval <= duration/2):
        raise ValueError("duration 2..3600 seconds, interval 0.5..10 seconds and at least two intervals required")
    app = pathlib.Path(args.app or flow["default_app"]).expanduser().resolve(strict=True)
    info = plistlib.loads((app / "Contents/Info.plist").read_bytes())
    manifest = json.loads(MANIFEST.read_text())
    if info.get("CFBundleIdentifier") != manifest["bundle_identifier"]:
        raise RuntimeError("target bundle identifier does not match the AgentSam manifest")
    executable = str(app / "Contents/MacOS" / info["CFBundleExecutable"])
    rows = process_table(os.getuid())
    roots = [p for p, row in rows.items() if row["exe"] == executable]
    duplicates = [p for p, row in rows.items() if row["exe"] != executable and
                  row["exe"].endswith("/Contents/MacOS/" + info["CFBundleExecutable"])]
    if len(roots) != 1 or duplicates:
        raise RuntimeError(f"launch exactly one target app and quit other AgentSam builds; target PIDs={roots}, other PIDs={duplicates}")
    root_pid = roots[0]
    metrics = MacMetrics()
    identity = metrics.measure(root_pid)
    if identity is None:
        raise RuntimeError("could not establish installed process identity")
    services = [s for s in manifest["native"]["background_services"]
                if "macos" in s["platforms"]]
    output = pathlib.Path.home() / ".agentsam" / "performance"
    output.mkdir(parents=True, exist_ok=True, mode=0o700)
    run_dir = pathlib.Path(__import__("tempfile").mkdtemp(prefix="desktop-footprint-", dir=output))
    provenance = dict(workflow_key=flow["workflow_key"], workflow_sha256=sha(FLOW),
                      diagnostic_sha256=sha(pathlib.Path(__file__)), native_manifest_sha256=sha(MANIFEST),
                      app=str(app), bundle_id=info.get("CFBundleIdentifier"),
                      version=info.get("CFBundleShortVersionString"), build=info.get("CFBundleVersion"),
                      executable_sha256=sha(executable), pid=root_pid, process_start_abstime=identity["start_abstime"],
                      phase=args.phase, macos=__import__("platform").mac_ver()[0],
                      logical_cpus=os.cpu_count(), requested_duration_seconds=duration, interval_seconds=interval,
                      responsibility_api_available=bool(metrics.responsibility), local_only=True)
    write_json(run_dir / "provenance.json", provenance)
    print(f"TARGET {executable} (PID {root_pid})\nEVIDENCE {run_dir}", flush=True)
    print(f"Recording {duration}s ({args.phase}); interact with the app for an active run.", flush=True)
    started = time.monotonic()
    snapshots = []
    termination = "completed"
    try:
        with (run_dir / "samples.jsonl").open("w") as log:
            while True:
                elapsed = time.monotonic() - started
                rows = process_table(os.getuid())
                now_identity = metrics.measure(root_pid)
                if (root_pid not in rows or rows[root_pid]["exe"] != executable or not now_identity
                        or now_identity["start_abstime"] != identity["start_abstime"]):
                    termination = "app_exited_or_restarted"
                    break
                if any(p != root_pid and r["exe"].endswith("/Contents/MacOS/" + info["CFBundleExecutable"])
                       for p, r in rows.items()):
                    termination = "competing_app_started"
                    break
                service_pids, service_obs = service_roots(services, os.getuid(), rows)
                responsible = {p: metrics.responsible(p) for p in rows}
                selected = classify(rows, root_pid, str(app), service_pids, responsible, [os.getpid()])
                current = sample(rows, selected, metrics, service_obs, responsible,
                                 dt.datetime.now(dt.timezone.utc).isoformat(), elapsed)
                add_interval(current, snapshots[-1] if snapshots else None)
                snapshots.append(current)
                log.write(json.dumps(current, allow_nan=False) + "\n")
                log.flush()
                if elapsed >= duration:
                    break
                remaining = started + min(duration, (int(elapsed / interval)+1)*interval) - time.monotonic()
                if remaining > 0:
                    time.sleep(remaining)
    except KeyboardInterrupt:
        termination = "interrupted"
    except (OSError, RuntimeError, subprocess.SubprocessError) as e:
        termination = "sampling_error:" + type(e).__name__
    summary = summarize(snapshots, termination, duration)
    write_json(run_dir / "summary.json", summary)
    write_json(run_dir / "evidence.json", dict(schema="agentsam.local.diagnostic.evidence.v1",
        authority="local_unverified", status=summary["status"],
        artifacts=[dict(path=name, sha256=sha(run_dir/name), byte_size=(run_dir/name).stat().st_size)
                   for name in FILES]))
    print(json.dumps(summary, indent=2), flush=True)
    print("\nObserved footprint (MiB; per-role peaks may occur at different times):", flush=True)
    for role, size in sorted(summary["peak_physical_footprint_by_role_bytes"].items(), key=lambda item: -item[1]):
        print(f"  {role:24s} {size / 1048576:8.2f} MiB", flush=True)
    peak = summary["peak_physical_footprint_sum_bytes"]
    if peak is not None:
        print(f"  {'TOTAL PEAK':24s} {peak / 1048576:8.2f} MiB", flush=True)
    print(f"EVIDENCE {run_dir}", flush=True)
    return 0 if summary["status"] == "observed" else 1


def verify(directory):
    directory = pathlib.Path(directory).resolve(strict=True)
    evidence = json.loads((directory / "evidence.json").read_text())
    if (evidence.get("schema") != "agentsam.local.diagnostic.evidence.v1"
            or evidence.get("authority") != "local_unverified"
            or [a["path"] for a in evidence["artifacts"]] != list(FILES)):
        raise ValueError("invalid evidence manifest")
    for entry in evidence["artifacts"]:
        file = directory / entry["path"]
        if file.is_symlink() or file.stat().st_size != entry["byte_size"] or sha(file) != entry["sha256"]:
            raise ValueError("evidence mismatch: " + entry["path"])
    print("Evidence integrity verified locally (not authenticated).")
    return 0


def main():
    flow = read_flow()
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="verb", required=True)
    sub.add_parser("review")
    run_parser = sub.add_parser("run")
    run_parser.add_argument("--duration", type=int)
    run_parser.add_argument("--interval", type=float)
    run_parser.add_argument("--phase", choices=["idle", "interactive"], default="interactive")
    run_parser.add_argument("--app", help="Explicit alternative app bundle (default: installed AgentSam)")
    verifier = sub.add_parser("verify")
    verifier.add_argument("directory")
    args = parser.parse_args()
    try:
        if args.verb == "review":
            print(json.dumps(flow, indent=2))
            return 0
        if args.verb == "verify":
            return verify(args.directory)
        return run(flow, args)
    except (ValueError, RuntimeError, OSError) as error:
        print(f"Desktop footprint: {error}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    # Private local evidence; no files are uploaded and no target is modified.
    os.umask(0o077)
    sys.exit(main())
