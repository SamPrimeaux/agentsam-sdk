"""AgentSam CLI -- stdlib argparse and native operations; Rich UI included.

  agentsam data d1-bloat --quick --format markdown --output-dir /tmp/d1-bloat
  agentsam data agentsam-walk --prefix agentsam_ --output-dir /tmp/walk
  agentsam repository inventory --repo-root .. --output-dir /tmp/scan --format json
  agentsam repository inventory --repo-root .. --format json | jq '.data.totals'
  agentsam repository scan-bloat --root src --min-kb 10 --top 30 --format json
  agentsam repository inspect --repo-root . --json --dupes | jq '.duplicates'
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from agentsam_sdk.runtime.contract import ToolInput, ToolResult


def _print_result(result: ToolResult, fmt: str) -> None:
    if fmt == "json":
        print(json.dumps(result.to_dict(), indent=2, default=str))
    else:
        try:
            from .terminal_ui import show_result
            show_result(result)
        except ImportError:
            print(json.dumps(result.to_dict(), indent=2, default=str))
        # When markdown artifacts were written, surface path; else dump summary data keys
        if fmt == "markdown" and result.ok and result.data.get("categories"):
            # stdout stays quiet when artifacts exist; callers use the .md file
            if not result.artifacts:
                from agentsam_sdk.repository.inventory import _markdown

                sys.stdout.write(_markdown(result.data))
        if fmt == "markdown" and result.ok and result.data.get("files") is not None:
            from agentsam_sdk.repository.scan_bloat import human_table

            sys.stdout.write(
                human_table(
                    result.data.get("files") or [],
                    scanned=int(result.data.get("file_count") or 0),
                    total_kb=float(result.data.get("total_kb") or 0),
                    total_tokens=int(result.data.get("total_est_tokens") or 0),
                )
            )


def _cmd_data_d1_bloat(args: argparse.Namespace) -> int:
    from agentsam_sdk.data import d1_bloat

    mode = "full" if args.full else "quick"
    ti = ToolInput(
        mode=mode,
        params={
            "db": args.db, "config": args.config, "repo_root": args.repo_root,
            "prefix": args.prefix, "workers": args.workers, "top": args.top,
        },
        output_dir=args.output_dir,
    )
    result = d1_bloat.run(ti)
    _print_result(result, args.format)
    return 0 if result.ok else 1


def _cmd_data_agentsam_walk(args: argparse.Namespace) -> int:
    from agentsam_sdk.data import agentsam_walk

    ti = ToolInput(
        mode="default",
        params={"db": args.db, "config": args.config, "repo_root": args.repo_root, "prefix": args.prefix},
        output_dir=args.output_dir,
    )
    result = agentsam_walk.run(ti)
    _print_result(result, args.format)
    return 0 if result.ok else 1


def _cmd_repository_inventory(args: argparse.Namespace) -> int:
    from agentsam_sdk.repository import inventory

    ti = ToolInput(
        mode="read-only",
        params={
            "repo_root": args.repo_root,
            "top": args.top,
            "min_bytes": args.min_bytes,
            "by_ext": args.by_ext,
            "include_node_modules": args.include_node_modules,
            "include_venvs": args.include_venvs,
            "include_git": args.include_git,
            "include_dist": args.include_dist,
            "follow_symlinks": args.follow_symlinks,
        },
        output_dir=args.output_dir,
    )
    result = inventory.run(ti)
    _print_result(result, args.format)
    return 0 if result.ok else 1


def _cmd_repository_scan_bloat(args: argparse.Namespace) -> int:
    from agentsam_sdk.repository import scan_bloat

    ti = ToolInput(
        mode="read-only",
        params={
            "root": args.root,
            "top": args.top,
            "min_kb": args.min_kb,
            "ext": args.ext,
            "exclude": args.exclude,
        },
        output_dir=args.output_dir,
    )
    result = scan_bloat.run(ti)
    # Agent capture: --json-envelope prints data payload only (legacy tools/scan_bloat.py)
    if args.json_envelope:
        print(json.dumps(result.data if result.ok else {"ok": False, "error": result.error}, indent=2))
        return 0 if result.ok else 1
    _print_result(result, args.format)
    return 0 if result.ok else 1


def _cmd_repository_inspect(args: argparse.Namespace) -> int:
    from agentsam_sdk.repository import inspect as repo_inspect

    argv: list[str] = []
    if args.repo_root:
        argv.extend(["--repo-root", args.repo_root])
    want_text = bool(args.text) or args.format in ("text", "markdown")
    want_json = bool(args.json) or args.format == "json" or not want_text
    if want_json and not want_text:
        argv.append("--json")
    if want_text and not want_json:
        argv.append("--text")
    if want_text and want_json:
        # Explicit both → JSON wins (machine default) unless only --text
        argv.append("--json")
    if args.dupes:
        argv.append("--dupes")
    if args.all:
        argv.append("--all")
    if args.since:
        argv.extend(["--since", args.since])
    if args.recent is not None:
        argv.extend(["--recent", str(args.recent)])
    if args.largest is not None:
        argv.extend(["--largest", str(args.largest)])
    if args.out:
        argv.extend(["--out", args.out])
    return repo_inspect.main_cli(argv)


def _cmd_cad_doctor(args: argparse.Namespace) -> int:
    from agentsam_sdk.cad import discover_freecad, discover_occt, probe_freecad, probe_occt

    results = {}
    if args.engine in ("all", "freecad"):
        results["freecad"] = probe_freecad(discover_freecad(), timeout=args.timeout)
    if args.engine in ("all", "occt"):
        results["occt"] = probe_occt(discover_occt(), timeout=args.timeout)
    print(json.dumps({"engines": results}, indent=2))
    return 0 if all(result.get("ready") for result in results.values()) else 1


def _cmd_cad_build(args: argparse.Namespace) -> int:
    from agentsam_sdk.cad import discover_freecad

    try:
        request = json.loads(Path(args.request).read_text(encoding="utf-8"))
    except (OSError, ValueError) as err:
        print(json.dumps({"ok": False, "error": f"cannot read request: {err}"}, indent=2))
        return 2
    if not isinstance(request, dict):
        print(json.dumps({"ok": False, "error": "request must be a JSON object"}, indent=2))
        return 2
    if args.out:
        request["output"] = str(Path(args.out).expanduser().resolve())
    elif request.get("output"):
        request["output"] = str(Path(str(request["output"])).expanduser().resolve())
    host = discover_freecad()
    if host is None:
        print(json.dumps({"ok": False, "error": "FreeCAD not found; run `agentsam py cad doctor` for what was checked"}, indent=2))
        return 1
    result = host.run(request, operation=args.operation, timeout=args.timeout)
    print(json.dumps(result, indent=2))
    return 0 if result.get("ok") else 1


def _cmd_doctor(args: argparse.Namespace) -> int:
    from .diagnostics import inspect_installation
    report = inspect_installation(verify_cad=args.verify_cad)
    if args.json:
        print(json.dumps(report, indent=2))
    else:
        try:
            from .terminal_ui import show_data_table
            show_data_table("AgentSam installation", [
                (row["name"], f'{row["state"]} · {row["detail"]}') for row in report["checks"]
            ])
        except ImportError:
            for row in report["checks"]:
                print(f'{row["name"]}: {row["state"]} · {row["detail"]}')
    return 0 if report["ok"] else 1


def build_parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(prog="agentsam-py", description="AgentSam Python SDK · local-first engineering tools")
    from .terminal_art import version_string
    ap.add_argument("--version", action="version", version=f"agentsam-sdk {version_string()}")
    ap.add_argument("--plain", "--no-color", action="store_true", help="disable colored terminal presentation")
    sub = ap.add_subparsers(dest="group", required=True)
    diag = sub.add_parser("doctor", help="check installed Python SDK and optional native runtimes")
    diag.add_argument("--json", action="store_true", help="machine-readable diagnostics")
    diag.add_argument("--verify-cad", action="store_true", help="run a real OCCT solid/export/reopen proof")
    diag.set_defaults(func=_cmd_doctor)

    cad = sub.add_parser("cad", help="discover and validate native CAD engines")
    cad_sub = cad.add_subparsers(dest="cad_command", required=True)
    doctor = cad_sub.add_parser("doctor", help="verify FreeCAD/OCCT with a real solid operation")
    doctor.add_argument("--engine", choices=("all", "freecad", "occt"), default="all")
    doctor.add_argument("--timeout", type=int, default=15, help="probe timeout in seconds (1-60)")
    doctor.set_defaults(func=_cmd_cad_doctor)
    build = cad_sub.add_parser("build", help="run the fixed FreeCAD adapter locally on a JSON request")
    build.add_argument("--request", required=True, help="adapter request JSON (schema_version 1)")
    build.add_argument("--out", help="artifact path; overrides the request's output")
    build.add_argument("--operation", choices=("build", "inspect"), default="build")
    build.add_argument("--timeout", type=float, default=120.0, help="seconds before the run is abandoned")
    build.set_defaults(func=_cmd_cad_build)

    data = sub.add_parser("data", help="D1 data audits")
    data_sub = data.add_subparsers(dest="cmd", required=True)

    bloat = data_sub.add_parser(
        "d1-bloat",
        help="database-scoped D1 audit (--quick=counts, --full=text sizes)",
    )
    bloat.add_argument("--db", help="D1 database name (else AGENTSAM_D1_DB_NAME)")
    bloat.add_argument("--config", help="wrangler config path (else AGENTSAM_WRANGLER_CONFIG)")
    bloat.add_argument("--repo-root", help="repo root wrangler runs from")
    bloat.add_argument("--quick", action="store_true", default=True,
                       help="All tables: COUNT(*) only (default)")
    bloat.add_argument("--full", action="store_true",
                       help="All tables: row counts + text/JSON LENGTH estimates")
    bloat.add_argument("--prefix", help="Only tables whose name starts with this prefix")
    bloat.add_argument("--workers", type=int, default=6)
    bloat.add_argument("--top", type=int, default=40)
    bloat.add_argument("--output-dir")
    bloat.add_argument("--format", choices=["json", "markdown"], default="markdown")
    bloat.set_defaults(func=_cmd_data_d1_bloat)

    walk = data_sub.add_parser("agentsam-walk", help="walk agentsam_* tables")
    walk.add_argument("--db")
    walk.add_argument("--config")
    walk.add_argument("--repo-root")
    walk.add_argument("--prefix", default="agentsam_")
    walk.add_argument("--output-dir")
    walk.add_argument("--format", choices=["json", "markdown"], default="markdown")
    walk.set_defaults(func=_cmd_data_agentsam_walk)

    repo = sub.add_parser("repository", help="repository-level audits")
    repo_sub = repo.add_subparsers(dest="cmd", required=True)
    inv = repo_sub.add_parser(
        "inventory",
        help="file counts + sizes by logical category (jq-friendly JSON)",
    )
    inv.add_argument("--repo-root", default=".")
    inv.add_argument("--output-dir")
    inv.add_argument("--format", choices=["json", "markdown"], default="json")
    inv.add_argument("--top", type=int, default=20, help="N largest files (0 to omit)")
    inv.add_argument("--min-bytes", type=int, default=0)
    inv.add_argument(
        "--by-ext",
        action=argparse.BooleanOptionalAction,
        default=True,
        help="Include by_extension_detail with byte rollups (default: on)",
    )
    inv.add_argument("--include-node-modules", action="store_true")
    inv.add_argument("--include-venvs", action="store_true")
    inv.add_argument("--include-git", action="store_true")
    inv.add_argument("--include-dist", action="store_true")
    inv.add_argument("--follow-symlinks", action="store_true")
    inv.set_defaults(func=_cmd_repository_inventory)

    sb = repo_sub.add_parser(
        "scan-bloat",
        help="largest runtime source files (KB/lines/est. tokens)",
    )
    sb.add_argument("--root", default=".", help="directory to scan (default: cwd)")
    sb.add_argument("--top", type=int, default=30)
    sb.add_argument("--min-kb", type=float, default=0)
    sb.add_argument(
        "--ext",
        default=".js,.ts,.jsx,.tsx,.mjs,.cjs",
        help="comma-separated extensions",
    )
    sb.add_argument("--exclude", default="", help="extra dir names to exclude")
    sb.add_argument("--output-dir")
    sb.add_argument("--format", choices=["json", "markdown"], default="markdown")
    sb.add_argument(
        "--json-envelope",
        action="store_true",
        help="print ToolResult.data JSON only (agent/terminal capture)",
    )
    sb.set_defaults(func=_cmd_repository_scan_bloat)

    insp = repo_sub.add_parser(
        "inspect",
        help="file walk: sizes + dates (+ optional --dupes SHA-256 groups)",
    )
    insp.add_argument("--repo-root", default=None)
    insp.add_argument("--format", choices=["json", "markdown", "text"], default="json")
    insp.add_argument("--json", action="store_true")
    insp.add_argument("--text", action="store_true")
    insp.add_argument("--dupes", action="store_true")
    insp.add_argument("--all", action="store_true")
    insp.add_argument("--since", default=None)
    insp.add_argument("--recent", type=int, default=50)
    insp.add_argument("--largest", type=int, default=30)
    insp.add_argument("--out", default=None)
    insp.set_defaults(func=_cmd_repository_inspect)

    for name, text in _REPOSITORY_PASSTHROUGH.items():
        repo_sub.add_parser(name, help=text, add_help=False)

    return ap


_REPOSITORY_PASSTHROUGH = {
    "intelligence": "architecture and churn snapshot of a repository (--json, --out)",
    "recon": "bounded task packets and finding-report validation (pack | validate)",
}


def _run_repository_passthrough(name: str, argv: list[str]) -> int:
    """These tools own their arguments; hand them the rest of the command line."""
    if name == "intelligence":
        from .repository.intelligence.cli import main_cli
    else:
        from .repository.recon.cli import main_cli
    return main_cli(argv)


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args_list = sys.argv[1:] if argv is None else argv
    if not args_list:
        from .terminal_art import run_home
        return run_home(parser)
    words = [a for a in args_list if a not in ("--plain", "--no-color")]
    if len(words) > 1 and words[0] == "repository" and words[1] in _REPOSITORY_PASSTHROUGH:
        return _run_repository_passthrough(words[1], words[2:])
    args = parser.parse_args(args_list)
    if args.plain:
        import os
        os.environ["AGENTSAM_PLAIN"] = "1"
    try:
        return args.func(args)
    except (OSError, RuntimeError, ValueError) as exc:
        try:
            from .terminal_ui import show_error
            show_error(exc)
        except ImportError:
            print(f"error: {exc}", file=sys.stderr)
        return 2 if isinstance(exc, ValueError) else 1


if __name__ == "__main__":
    sys.exit(main())
