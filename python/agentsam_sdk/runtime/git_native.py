"""Native Git runtime: the installed Git binary, no shell or Go dependency."""

from __future__ import annotations

import base64
import os
import re
import secrets
import shutil
import signal
import subprocess
import threading
import time
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit

from .runtime_operations import (
    GIT_BINDINGS,
    GIT_DOMAINS,
    GIT_FEATURE_VERSIONS,
    GIT_POLICY,
)

MiB = 1 << 20
STRUCTURED = (
    "inspect",
    "status",
    "diff",
    "log",
    "resolve",
    "refs",
    "branches",
    "worktrees",
    "show",
    "tree",
    "object",
    "index",
    "reflog",
    "blame",
)
FORCED = {
    "GIT_TERMINAL_PROMPT": "0",
    "GIT_PAGER": "cat",
    "PAGER": "cat",
    "GIT_EDITOR": "true",
    "GIT_SEQUENCE_EDITOR": "true",
    "GIT_MERGE_AUTOEDIT": "no",
    "GCM_INTERACTIVE": "never",
    "LC_ALL": "C",
}
OVERRIDES = {
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_INDEX_FILE",
    "GIT_COMMON_DIR",
    "GIT_OBJECT_DIRECTORY",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    "GIT_NAMESPACE",
    "GIT_PREFIX",
}


class GitError(Exception):
    def __init__(self, status, code, message):
        super().__init__(message)
        self.status, self.code = status, code


def fail(status, code, message):
    raise GitError(status, code, message)


def cwd_for(value):
    if not isinstance(value, str) or "\x00" in value or len(value) > 4096:
        fail(400, "git_cwd_invalid", "invalid filesystem path")
    path = Path(value.strip() or str(Path.home())).expanduser()
    if not path.is_absolute():
        path = Path.home() / path
    if not path.is_dir():
        fail(400, "git_cwd_invalid", "Git working directory must be a directory")
    return str(path.resolve())


def run(cwd, argv, timeout=15000, limit=8 * MiB, stdin=""):
    """Drain both streams concurrently; never collect unbounded subprocess output."""
    start = time.monotonic()
    try:
        proc = subprocess.Popen(
            ["git", *argv],
            cwd=cwd,
            env={
                **{k: v for k, v in os.environ.items() if k not in OVERRIDES},
                **FORCED,
            },
            stdin=subprocess.PIPE if stdin else subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            start_new_session=os.name == "posix",
        )
    except FileNotFoundError:
        fail(503, "git_unavailable", "Git is not installed")
    except OSError as exc:
        fail(400, "git_command_failed", str(exc))
    streams = [[bytearray(), False], [bytearray(), False]]

    def drain(pipe, result):
        with pipe:
            while True:
                chunk = pipe.read(65536)
                if not chunk:
                    break
                room = max(0, limit - len(result[0]))
                result[0].extend(chunk[:room])
                if len(chunk) > room:
                    result[1] = True

    threads = [
        threading.Thread(target=drain, args=(pipe, result), daemon=True)
        for pipe, result in zip((proc.stdout, proc.stderr), streams)
    ]
    for thread in threads:
        thread.start()
    if stdin:

        def write():
            try:
                with proc.stdin:
                    proc.stdin.write(stdin.encode())
            except (BrokenPipeError, OSError):
                pass

        threading.Thread(target=write, daemon=True).start()
    timed = False
    try:
        code = proc.wait(timeout=timeout / 1000)
    except subprocess.TimeoutExpired:
        timed = True
        code = -1
    # Also terminate descendants retaining pipe handles after the Git process exited.
    if timed or any(t.is_alive() for t in threads):
        for thread in threads:
            thread.join(
                timeout=max(0, min(0.1, timeout / 1000 - (time.monotonic() - start)))
            )
        if timed or any(t.is_alive() for t in threads):
            try:
                if os.name == "posix":
                    os.killpg(proc.pid, signal.SIGKILL)
                else:
                    proc.kill()
            except OSError:
                pass
    if timed:
        proc.wait()
    for thread in threads:
        thread.join(timeout=2)
    return (
        bytes(streams[0][0]),
        bytes(streams[1][0]),
        code,
        streams[0][1],
        streams[1][1],
        timed,
        int((time.monotonic() - start) * 1000),
    )


def query(cwd, *argv, allow_one=False, limit=8 * MiB):
    out, err, code, ot, et, timed, _ = run(cwd, ["--no-pager", *argv], limit=limit)
    if timed:
        fail(504, "git_timeout", "Git inspection timed out")
    if ot or et:
        fail(413, "git_output_too_large", "Git output exceeded inspection budget")
    if code and not (allow_one and code == 1):
        msg = (err or out).decode("utf-8", "replace").strip()
        fail(
            409 if "not a git repository" in msg.lower() else 400,
            "not_git_repository"
            if "not a git repository" in msg.lower()
            else "git_command_failed",
            msg[:500],
        )
    return out


def txt(cwd, *args, **kw):
    return query(cwd, *args, **kw).decode("utf-8", "replace")


def optional(cwd, *args):
    try:
        return txt(cwd, *args).strip()
    except GitError:
        return ""


def installed():
    if not shutil.which("git"):
        return set()
    try:
        return set(txt(None, "--list-cmds=main,others,builtins").split())
    except GitError:
        return set()


def operations():
    cmds = installed()
    if not cmds:
        return []
    return [
        "git.discover",
        "git.execute",
        *["git." + s for s in STRUCTURED],
        *[k for k, v in GIT_BINDINGS.items() if v in cmds],
    ]


def has(args, *flags):
    for arg in args:
        if arg == "--":
            break
        for flag in flags:
            if (
                arg == flag
                or arg.startswith(flag + "=")
                or len(flag) == 2
                and arg.startswith("-")
                and not arg.startswith("--")
                and flag[1:] in arg[1:]
            ):
                return True
    return False


def classify(args, alias=""):
    cmd, *rest = args
    classes = ["read" if cmd in GIT_POLICY["readCommands"] else "write"]
    pos = [
        a
        for a in rest[: rest.index("--") if "--" in rest else len(rest)]
        if not a.startswith("-")
    ]
    first = pos[0] if pos else ""
    code = (
        cmd in GIT_POLICY["codeExecutionCommands"]
        or has(rest, "--upload-pack", "--receive-pack", "--exec")
        or cmd == "rebase"
        and has(rest, "-x")
    )
    inter = (
        cmd in GIT_POLICY["terminalOnlyCommands"]
        or cmd == "add"
        and has(rest, "-p", "--patch", "-i", "--interactive", "-e", "--edit")
        or cmd == "rebase"
        and has(rest, "-i", "--interactive")
        or cmd in ("checkout", "restore", "reset", "stash")
        and has(rest, "-p", "--patch")
        or cmd == "help"
        and not has(rest, "-a", "--all", "-g", "--guides", "-c", "--config")
    )
    if alias:
        return (
            (
                ["executes_code", "write"]
                if alias.lstrip().startswith("!")
                else ["write"]
            ),
            alias.lstrip().startswith("!"),
            False,
        )
    if (
        cmd in ("config", "clone")
        and any(
            re.search(
                r"(?:alias\.|core\.(?:sshcommand|fsmonitor|hookspath|pager|editor|askpass|gitproxy)|sequence\.editor|diff\.external|uploadpack\.packobjectshook|protocol\.ext\.allow|gpg\..*program|credential\..*helper|(?:diff|merge|filter|difftool|mergetool|browser|man)\..*)",
                a,
                re.IGNORECASE,
            )
            for a in rest
        )
        and (
            cmd == "clone"
            or len(pos) > 1
            and first not in ("get", "list")
            or has(rest, "--add", "--replace-all", "--edit", "-e")
        )
    ):
        code = True
    if cmd == "submodule" and first == "foreach" or cmd == "bisect" and first == "run":
        code = True
    if cmd == "config" and (
        first in ("get", "list")
        or len(pos) < 2
        and not has(
            rest,
            "--add",
            "--unset",
            "--edit",
            "--replace-all",
            "--remove-section",
            "--rename-section",
        )
    ):
        classes = ["read"]
    if (
        cmd == "stash"
        and first in ("list", "show")
        or cmd == "worktree"
        and first == "list"
        or cmd == "notes"
        and first in ("", "list", "show")
        or cmd == "remote"
        and first in ("", "show", "get-url")
        or cmd == "reflog"
        and first in ("", "show", "list", "exists")
        or cmd == "sparse-checkout"
        and first == "list"
        or cmd == "submodule"
        and first in ("", "status", "summary")
        or cmd in ("branch", "tag")
        and (
            not pos
            or has(
                rest,
                "-l",
                "--list",
                "--contains",
                "--merged",
                "--no-merged",
                "--show-current",
            )
        )
        and not has(rest, "-d", "-D", "-m", "-M", "-c", "-C")
    ):
        classes = ["read"]
    if (
        cmd in GIT_POLICY["networkCommands"]
        or cmd == "remote"
        and first in ("update", "prune")
        or cmd == "submodule"
        and first in ("update", "sync")
    ):
        classes.append("network")
    if code:
        classes.append("executes_code")
    if (
        cmd in ("reset", "rebase", "filter-branch")
        or cmd == "commit"
        and has(rest, "--amend")
    ):
        classes.append("history_rewrite")
    if (
        cmd in ("clean", "filter-branch")
        or cmd == "reset"
        and has(rest, "--hard", "--merge", "--keep")
        or cmd == "push"
        and (
            has(
                rest,
                "-f",
                "--force",
                "--force-with-lease",
                "--force-if-includes",
                "-d",
                "--delete",
                "--mirror",
                "--prune",
            )
            or any(p.startswith(("+", ":")) for p in pos)
        )
        or cmd == "branch"
        and has(rest, "-D")
        or cmd == "tag"
        and has(rest, "-d", "--delete")
        or cmd == "checkout"
        and (has(rest, "-f", "--force") or "--" in rest)
        or cmd == "switch"
        and has(rest, "-f", "--force", "--discard-changes")
        or cmd == "restore"
        and not (has(rest, "--staged", "-S") and not has(rest, "--worktree", "-W"))
        or cmd == "rm"
        and not has(rest, "--cached", "-n", "--dry-run")
        or cmd == "stash"
        and first in ("drop", "clear")
        or cmd == "worktree"
        and first in ("remove", "prune")
        or cmd == "reflog"
        and first in ("expire", "delete")
        or cmd == "prune"
        and not has(rest, "-n", "--dry-run")
        or cmd == "gc"
        and has(rest, "--aggressive", "--prune=now")
        or cmd == "update-ref"
        and has(rest, "-d")
    ):
        classes.append("destructive")
    if (
        cmd == "push"
        and "destructive" in classes
        and has(
            rest,
            "-f",
            "--force",
            "--force-with-lease",
            "--force-if-includes",
            "-d",
            "--delete",
            "--mirror",
            "--prune",
        )
    ):
        classes.append("history_rewrite")
    if cmd.startswith("credential"):
        classes.append("credentials")
    return classes, code, inter


def number(inp, snake, camel, default, maximum):
    a = inp.get(snake, 0)
    b = inp.get(camel, 0)
    if type(a) is not int or type(b) is not int:
        fail(400, "invalid_input", "numeric input must be an integer")
    n = max(a, b)
    return min(n, maximum) if n > 0 else default


def execute(cwd, inp, fixed=None):
    args = inp.get("args", [])
    if not isinstance(args, list) or any(not isinstance(a, str) for a in args):
        fail(400, "git_args_invalid", "args must contain strings")
    if fixed:
        args = [fixed, *args]
    if (
        not args
        or len(args) > 512
        or sum(len(a.encode()) for a in args) > 256 * 1024
        or any("\x00" in a for a in args)
    ):
        fail(400, "git_args_invalid", "invalid argv")
    cmd = args[0]
    if cmd == "--version" and len(args) == 1:
        cmd = "version"
    elif cmd.startswith("-"):
        fail(400, "git_global_option_denied", "use cwd and a Git subcommand")
    elif not re.fullmatch(r"[a-z][a-z0-9-]{0,63}", cmd):
        fail(400, "git_args_invalid", "invalid Git subcommand")
    alias = (
        "" if cmd in installed() else optional(cwd, "config", "--get", "alias." + cmd)
    )
    if not alias and cmd not in installed():
        fail(400, "git_command_unknown", "Git command is not installed")
    classes, code, interactive = classify([cmd, *args[1:]], alias)
    if inp.get("interactive") is True or interactive:
        fail(
            409, "git_requires_terminal", "interactive Git requires a terminal session"
        )
    if code and not (
        inp.get("allowCodeExecution") is True or inp.get("allow_code_execution") is True
    ):
        fail(
            403,
            "git_code_execution_not_allowed",
            "explicit code execution permission required",
        )
    stdin = inp.get("stdin", "")
    if not isinstance(stdin, str):
        fail(400, "invalid_input", "stdin must be a string")
    if len(stdin.encode()) > 8 * MiB:
        fail(413, "git_stdin_too_large", "stdin exceeds 8 MiB")
    out, err, exit_code, ot, et, timed, duration = run(
        cwd,
        args,
        number(
            inp,
            "timeout_ms",
            "timeoutMs",
            300000 if "network" in classes else 60000,
            3600000,
        ),
        number(inp, "max_output_bytes", "maxOutputBytes", 8 * MiB, 64 * MiB),
        stdin,
    )
    encoding = "utf8"
    if inp.get("encoding") == "base64":
        output = base64.b64encode(out).decode()
        encoding = "base64"
    else:
        try:
            output = out.decode()
        except UnicodeDecodeError:
            output = out.decode("utf-8", "replace")
            encoding = "utf8-lossy"
    return {
        "executionId": "gx_" + secrets.token_hex(10),
        "command": cmd,
        "classes": classes,
        "exitCode": exit_code,
        "stdout": output,
        "stderr": err.decode("utf-8", "replace"),
        "stdoutEncoding": encoding,
        "stdoutTruncated": ot,
        "stderrTruncated": et,
        "durationMs": duration,
        "cancelled": False,
        "timedOut": timed,
    }


def discover(cwd):
    cmds = installed()
    if not cmds:
        return {"installed": False}
    aliases = sorted(
        {
            line.split(" ", 1)[0][6:]
            for line in optional(
                cwd, "config", "--get-regexp", r"^alias\."
            ).splitlines()
            if line.startswith("alias.")
        }
    )
    rows = []
    for cmd in sorted(cmds | set(aliases)):
        name = "git.command." + cmd
        op = name if name in GIT_BINDINGS and cmd in cmds else "git.execute"
        rows.append(
            dict(
                name=cmd,
                operation=op,
                available=True,
                argsIncludeCommand=op == "git.execute",
                **({"alias": True} if cmd not in cmds else {}),
            )
        )
    external = optional(None, "--list-cmds=others").split()
    version = optional(None, "version")
    match = re.search(r"(\d+)\.(\d+)", version)
    current = tuple(map(int, match.groups())) if match else (0, 0)
    features = {
        key: current >= tuple(floor) for key, floor in GIT_FEATURE_VERSIONS.items()
    }
    features["lfs"] = "lfs" in external
    domains = [
        {
            "name": row["name"],
            "commands": [
                {"name": cmd, "available": cmd in cmds, "classes": classify([cmd])[0]}
                for cmd in row["commands"]
            ],
        }
        for row in GIT_DOMAINS
    ]
    grouped = {cmd for row in GIT_DOMAINS for cmd in row["commands"]}
    return {
        "installed": True,
        "version": version,
        "path": shutil.which("git"),
        "execPath": optional(None, "--exec-path"),
        "commands": rows,
        "aliases": aliases,
        "external": external,
        "otherNative": sorted(cmds - set(external) - grouped),
        "domains": domains,
        "features": features,
        "identity": {
            **{
                k: bool(optional(cwd, "config", "--get", v))
                for k, v in {
                    "userName": "user.name",
                    "userEmail": "user.email",
                    "credentialHelper": "credential.helper",
                }.items()
            },
            "signing": optional(cwd, "config", "--get", "commit.gpgsign") == "true",
        },
        "execution": {
            "defaultTimeoutMs": 60000,
            "networkTimeoutMs": 300000,
            "maxTimeoutMs": 3600000,
            "defaultOutputBytes": 8 * MiB,
            "maxOutputBytes": 64 * MiB,
            "interactive": False,
            "classes": [
                "read",
                "write",
                "network",
                "destructive",
                "history_rewrite",
                "executes_code",
                "credentials",
            ],
            "codeExecutionRequiresFlag": "allowCodeExecution",
        },
    }


def ref_for(inp, default="HEAD"):
    ref = inp.get("ref", default) or default
    if (
        not isinstance(ref, str)
        or len(ref) > 1024
        or ref.startswith("-")
        or any(c in ref for c in "\x00\r\n")
    ):
        fail(400, "git_ref_invalid", "invalid Git revision")
    return ref


def path_for(value):
    if not isinstance(value, str):
        fail(400, "git_path_invalid", "invalid repository path")
    value = value.strip().replace("\\", "/")
    if (
        not value
        or value.startswith("/")
        or "\x00" in value
        or ".." in value.split("/")
        or ".git" in value.split("/")
        or re.match(r"^[A-Za-z]:", value)
    ):
        fail(400, "git_path_invalid", "invalid repository path")
    return value


def limit_for(inp, base, ceiling):
    return number(inp, "limit", "limit", base, ceiling)


def id_for(cwd, ref, kind=""):
    return txt(cwd, "rev-parse", "--verify", "--end-of-options", ref + kind).strip()


def records(raw, n):
    if not raw:
        return []
    fields = raw.removesuffix("\x00").split("\x00")
    if len(fields) % n:
        fail(502, "git_output_invalid", "unexpected Git records")
    return [fields[i : i + n] for i in range(0, len(fields), n)]


def structured(op, cwd, inp):
    ref = ref_for(inp)
    if op == "resolve":
        return {"ref": ref, "commit": id_for(cwd, ref, "^{commit}")}
    if op in ("log", "reflog"):
        limit = limit_for(inp, 50, 200 if op == "log" else 1000)
        if op == "log":
            rows = records(
                txt(
                    cwd,
                    "log",
                    "--no-show-signature",
                    "--no-notes",
                    "--no-patch",
                    "--format=%H%x00%P%x00%aI%x00%s",
                    "-z",
                    "-n",
                    str(limit),
                    id_for(cwd, ref, "^{commit}"),
                    "--",
                ),
                4,
            )
            return {
                "commits": [
                    {"commit": a, "parents": b.split(), "authored_at": c, "subject": d}
                    for a, b, c, d in rows
                ],
                "limit": limit,
            }
        rows = records(
            txt(
                cwd,
                "log",
                "-g",
                "--no-show-signature",
                "-z",
                "-n",
                str(limit),
                "--format=%H%x00%gd%x00%gs%x00%cI",
                ref,
                "--",
            ),
            4,
        )
        return {
            "ref": ref,
            "entries": [
                {"commit": a, "selector": b, "message": c, "date": d}
                for a, b, c, d in rows
            ],
            "limit": limit,
        }
    if op == "worktrees":
        rows = []
        row = {}
        for line in txt(cwd, "worktree", "list", "--porcelain", "-z").split("\x00"):
            if not line:
                if row:
                    rows.append(row)
                    row = {}
            else:
                key, sep, value = line.partition(" ")
                row[key] = value if sep else True
        return {"worktrees": rows}
    if op in ("refs", "branches"):
        ns = inp.get("namespaces", ["heads", "remotes", "tags"]) or [
            "heads",
            "remotes",
            "tags",
        ]
        if not isinstance(ns, list) or any(
            n not in ("heads", "remotes", "tags", "notes", "stash", "all") for n in ns
        ):
            fail(400, "git_namespace_invalid", "invalid namespaces")
        prefixes = (
            ["refs/heads", "refs/remotes"]
            if op == "branches"
            else []
            if "all" in ns
            else ["refs/" + n for n in ns]
        )
        fmt = "%(refname)%00%(objectname)%00%(objecttype)%00%(*objectname)%00%(HEAD)%00%(upstream)%00%(upstream:track)%00%(creatordate:iso-strict)%00%(subject)"
        rows = []
        for line in txt(
            cwd,
            "for-each-ref",
            "--sort=refname",
            "--count=" + str(5000 if op == "branches" else limit_for(inp, 500, 5000)),
            "--format=" + fmt,
            *prefixes,
        ).splitlines():
            a, b, c, d, e, f, g, h, i = line.split("\x00")
            row = {
                "ref": a,
                "shortName": re.sub(r"^refs/(heads|remotes|tags)/", "", a),
                "object": b,
                "type": c,
                "commit": d or b,
                "current": e == "*",
                "remote": a.startswith("refs/remotes/"),
                "tag": a.startswith("refs/tags/"),
                "annotated": bool(d),
                "date": h,
                "subject": i,
            }
            if f:
                row.update(upstream=f, track=g.strip("[]"))
            rows.append(
                row
                if op == "refs"
                else {
                    "ref": a,
                    "commit": b,
                    "current": row["current"],
                    "remote": row["remote"],
                }
            )
        return {op: rows}
    if op in ("tree", "index"):
        tree = id_for(cwd, ref, "^{tree}") if op == "tree" else None
        args = (
            [
                "ls-tree",
                "-z",
                "-l",
                *(["-r"] if inp.get("recursive") is True else []),
                tree,
                "--",
            ]
            if tree
            else ["ls-files", "-z", "--stage", "--"]
        )
        if inp.get("path"):
            args.append(path_for(inp["path"]))
        entries = []
        unmerged = 0
        for line in txt(cwd, *args).split("\x00"):
            if not line:
                continue
            meta, name = line.split("\t", 1)
            fields = meta.split()
            if tree:
                row = {
                    "mode": fields[0],
                    "type": fields[1],
                    "object": fields[2],
                    "path": name,
                }
                if fields[3].isdigit():
                    row["size"] = int(fields[3])
            else:
                stage = int(fields[2])
                unmerged += stage > 0
                row = {
                    "mode": fields[0],
                    "object": fields[1],
                    "stage": stage,
                    "path": name,
                }
            entries.append(row)
        limit = limit_for(inp, 1000 if tree else 2000, 10000 if tree else 50000)
        return dict(
            entries=entries[:limit],
            truncated=len(entries) > limit,
            **({"ref": ref, "tree": tree} if tree else {"unmerged": unmerged}),
        )
    if op == "object":
        ref = ref_for(inp, "")
        if not ref:
            fail(400, "git_ref_invalid", "ref required")
        oid = id_for(cwd, ref)
        typ = txt(cwd, "cat-file", "-t", oid).strip()
        size = int(txt(cwd, "cat-file", "-s", oid).strip())
        out, err, code, trunc, _, timed, _ = run(
            cwd,
            ["cat-file", "blob" if typ == "blob" else "-p", oid],
            limit=number(inp, "max_bytes", "maxBytes", MiB, 8 * MiB),
        )
        if code or timed:
            fail(400, "git_command_failed", err.decode("utf-8", "replace"))
        try:
            content = out.decode()
            enc = "utf8"
            assert b"\x00" not in out
        except (UnicodeDecodeError, AssertionError):
            content = base64.b64encode(out).decode()
            enc = "base64"
        return {
            "object": oid,
            "type": typ,
            "size": size,
            "truncated": trunc,
            "encoding": enc,
            "content": content,
        }
    if op == "blame":
        path = path_for(inp.get("path"))
        ref = ref_for(inp, "")
        limit = limit_for(inp, 2000, 20000)
        start = number(inp, "start_line", "startLine", 0, 2**31 - 1)
        end = number(inp, "end_line", "endLine", 0, 2**31 - 1)
        args = (
            ["blame", "--porcelain"]
            + (
                ["-L", f"{start},{end if end >= start else start + limit - 1}"]
                if start
                else []
            )
            + ([ref] if ref else [])
            + ["--", path]
        )
        metas = {}
        lines = []
        current = ""
        line_no = 0
        for line in txt(cwd, *args).split("\n"):
            if line.startswith("\t"):
                lines.append(
                    dict(
                        line=line_no, commit=current, content=line[1:], **metas[current]
                    )
                )
                continue
            fields = line.split()
            if len(fields) >= 3 and re.fullmatch(
                r"[0-9a-f]{40}|[0-9a-f]{64}", fields[0]
            ):
                current = fields[0]
                line_no = int(fields[2])
                metas.setdefault(
                    current,
                    {
                        "author": "",
                        "email": "",
                        "authoredAt": 0,
                        "summary": "",
                        "boundary": False,
                    },
                )
                continue
            if current:
                key, _, value = line.partition(" ")
                if key == "author":
                    metas[current]["author"] = value
                elif key == "author-mail":
                    metas[current]["email"] = value.strip("<>")
                elif key == "author-time":
                    metas[current]["authoredAt"] = int(value)
                elif key == "summary":
                    metas[current]["summary"] = value
                elif key == "boundary":
                    metas[current]["boundary"] = True
        return {
            "path": path,
            "ref": ref,
            "lines": lines[:limit],
            "truncated": len(lines) > limit,
        }
    if op == "show":
        oid = id_for(cwd, ref, "^{commit}")
        a, b, c, d, e, f, g, h, i, j, k = txt(
            cwd,
            "show",
            "-s",
            "--no-show-signature",
            "--no-notes",
            "--format=%H%x00%T%x00%P%x00%an%x00%ae%x00%aI%x00%cn%x00%ce%x00%cI%x00%s%x00%B",
            oid,
        ).split("\x00", 10)
        parents = c.split()
        target = [parents[0], oid] if parents else ["--root", oid]
        base = ["diff-tree", "-r", "-z", "--no-commit-id", "-M"]
        names = txt(cwd, *base, "--name-status", *target).split("\x00")
        files = []
        n = 0
        while n < len(names) and names[n]:
            status = names[n]
            n += 1
            row = {"status": status[0]}
            if len(status) > 1 and status[1:].isdigit():
                row["similarity"] = int(status[1:])
            if status[0] in "RC":
                row["previousPath"] = names[n]
                n += 1
            row["path"] = names[n]
            n += 1
            files.append(row)
        counts = numstats(txt(cwd, *base, "--numstat", *target))
        for row in files:
            if row["path"] in counts:
                row["additions"], row["deletions"] = counts[row["path"]]
        return {
            "commit": a,
            "tree": b,
            "parents": parents,
            "author": {"name": d, "email": e, "date": f},
            "committer": {"name": g, "email": h, "date": i},
            "subject": j,
            "message": k.rstrip("\n"),
            "files": files[:1000],
            "filesTruncated": len(files) > 1000,
        }
    if op == "inspect":
        bare = txt(cwd, "rev-parse", "--is-bare-repository").strip() == "true"
        val = lambda *a: optional(cwd, *a)
        gd = val("rev-parse", "--absolute-git-dir")
        h = val("symbolic-ref", "-q", "HEAD")
        c = val("rev-parse", "--verify", "-q", "HEAD")
        remotes = {}
        for line in val(
            "config", "--local", "--get-regexp", r"^remote\..*\.(pushurl|url)$"
        ).splitlines():
            key, _, url = line.partition(" ")
            name, kind = key[7:].rsplit(".", 1)
            if "://" in url and "@" in urlsplit(url).netloc:
                u = urlsplit(url)
                url = urlunsplit(
                    (u.scheme, u.netloc.rsplit("@", 1)[-1], u.path, u.query, u.fragment)
                )
            remotes.setdefault(name, {})[kind] = url
        counts = {}
        for line in val("count-objects", "-v").splitlines():
            key, _, value = line.partition(": ")
            if value.isdigit():
                counts[key] = int(value)
        hooks = Path(val("rev-parse", "--git-path", "hooks") or ".")
        if not hooks.is_absolute():
            hooks = Path(cwd) / hooks
        state = sorted(
            {
                label
                for name, label in {
                    "MERGE_HEAD": "merge",
                    "CHERRY_PICK_HEAD": "cherry-pick",
                    "REVERT_HEAD": "revert",
                    "BISECT_LOG": "bisect",
                    "rebase-merge": "rebase",
                    "rebase-apply": "rebase",
                    "sequencer": "sequencer",
                }.items()
                if (Path(gd) / name).exists()
            }
        )
        return dict(
            bare=bare,
            **({} if bare else {"topLevel": val("rev-parse", "--show-toplevel")}),
            gitDir=gd,
            commonDir=val("rev-parse", "--path-format=absolute", "--git-common-dir"),
            shallow=val("rev-parse", "--is-shallow-repository") == "true",
            objectFormat=val("rev-parse", "--show-object-format"),
            head={
                "commit": c or None,
                "ref": h or None,
                "detached": not h and bool(c),
                "unborn": not c,
            },
            operationsInProgress=state,
            remotes=remotes,
            identity={
                "userName": bool(val("config", "--get", "user.name")),
                "userEmail": bool(val("config", "--get", "user.email")),
                "signing": val("config", "--type=bool", "--get", "commit.gpgsign")
                == "true",
            },
            objects={
                k: counts.get(v, 0)
                for k, v in {
                    "loose": "count",
                    "looseSizeKiB": "size",
                    "packed": "in-pack",
                    "packs": "packs",
                    "packSizeKiB": "size-pack",
                    "prunePackable": "prune-packable",
                    "garbage": "garbage",
                }.items()
            },
            activeHooks=sorted(
                p.name
                for p in hooks.iterdir()
                if p.is_file()
                and not p.name.endswith(".sample")
                and os.access(p, os.X_OK)
            )
            if hooks.is_dir()
            else [],
            stashes=int(val("rev-list", "-g", "--count", "refs/stash") or 0),
        )
    if op in ("status", "diff"):
        return status_diff(op, cwd, inp)
    fail(404, "runtime_operation_unsupported", "unknown Git operation")


def numstats(raw):
    tokens = raw.split("\x00")
    out = {}
    n = 0
    while n < len(tokens):
        line = tokens[n]
        n += 1
        if not line:
            continue
        a, b, p = line.split("\t", 2)
        if not p:
            n += 1
            p = tokens[n]
            n += 1
        out[p] = (int(a) if a.isdigit() else None, int(b) if b.isdigit() else None)
    return out


def status_diff(op, cwd, inp):
    txt(cwd, "rev-parse", "--show-toplevel")
    prefix = optional(cwd, "rev-parse", "--show-prefix")
    strip = lambda s: s[len(prefix) :] if prefix and s.startswith(prefix) else s
    out = {
        "scope": "working_tree",
        "branch": None,
        "base": None,
        "upstream": None,
        "ahead": 0,
        "behind": 0,
        "stagedCount": 0,
        "unstagedCount": 0,
        "untrackedCount": 0,
        "additions": 0,
        "deletions": 0,
        "files": [],
    }
    tokens = txt(
        cwd,
        "status",
        "--porcelain=v2",
        "-z",
        "--branch",
        "--untracked-files=all",
        "--",
        ".",
    ).split("\x00")
    n = 0
    head = optional(cwd, "rev-parse", "--verify", "HEAD")
    counts = numstats(
        optional(
            cwd,
            "diff",
            "--numstat",
            "-z",
            "--find-renames",
            *(["HEAD"] if head else ["--cached"]),
            "--",
            ".",
        )
    )
    counts = {strip(k): v for k, v in counts.items()}
    while n < len(tokens):
        line = tokens[n]
        n += 1
        if line.startswith("# branch.head "):
            out["branch"] = line[14:] if line[14:] != "(unknown)" else None
            continue
        if line.startswith("# branch.upstream "):
            out["upstream"] = line[18:]
            continue
        if line.startswith("# branch.ab "):
            out["ahead"], out["behind"] = (abs(int(x)) for x in line[12:].split())
            continue
        if not line or line[0] not in "?12u":
            continue
        kind = line[0]
        fields = line.split(" ", {"?": 1, "1": 8, "2": 9, "u": 10}[kind])
        path = strip(fields[-1])
        xy = "??" if kind == "?" else fields[1]
        prev = None
        if kind == "2":
            prev = strip(tokens[n])
            n += 1
        if kind == "?" and ".agentsam" in path.split("/")[:-1]:
            continue
        status = (
            "untracked"
            if kind == "?"
            else "conflict"
            if kind == "u"
            else "renamed"
            if any(x in xy for x in "RC")
            else "deleted"
            if "D" in xy
            else "added"
            if "A" in xy
            else "modified"
        )
        staged = kind != "?" and xy[0] not in ".?"
        unstaged = kind == "?" or xy[1] != "."
        a, b = counts.get(path, (0, 0))
        if kind == "?":
            try:
                file = Path(cwd) / path
                if (
                    not file.resolve().is_relative_to(Path(cwd).resolve())
                    or file.stat().st_size > MiB
                ):
                    a = None
                else:
                    data = file.read_bytes()
                    a = None if b"\x00" in data else len(data.splitlines())
            except OSError:
                a = None
        row = {
            "path": path,
            "status": status,
            "staged": staged,
            "unstaged": unstaged,
            "statusRaw": xy,
            "additions": a,
            "deletions": b,
        }
        if prev:
            row["previousPath"] = prev
        out["files"].append(row)
        out["stagedCount"] += staged
        out["unstagedCount"] += unstaged
        out["untrackedCount"] += kind == "?"
        out["additions"] += a or 0
        out["deletions"] += b or 0
    out["files"].sort(key=lambda r: r["path"])
    if op == "status":
        return out
    path = path_for(inp.get("path"))
    file = Path(cwd) / path
    if not file.resolve().is_relative_to(Path(cwd).resolve()):
        fail(400, "git_path_invalid", "outside working directory")
    row = next((r for r in out["files"] if r["path"] == path), None)
    if row is None:
        fail(404, "git_file_unchanged", "file unchanged")
    args = ["diff", "--no-ext-diff", "--no-textconv", "--no-color", "--unified=3"]
    if row["status"] == "untracked":
        args += ["--no-index", "--", os.devnull, str(file)]
    else:
        args += [
            "--find-renames",
            *(["HEAD"] if head else ["--cached"]),
            "--",
            *([row["previousPath"]] if row.get("previousPath") else []),
            path,
        ]
    patch = txt(cwd, *args, allow_one=True, limit=4 * MiB)
    binary = "Binary files " in patch or "GIT binary patch" in patch
    original = ""
    if row["status"] not in ("added", "untracked"):
        try:
            original = txt(cwd, "show", "HEAD:" + prefix + path)
        except GitError:
            pass
    modified = ""
    if file.is_file() and row["status"] != "deleted":
        if file.stat().st_size > MiB:
            binary = True
        else:
            try:
                modified = file.read_bytes().decode()
                binary = binary or "\x00" in modified
            except UnicodeDecodeError:
                binary = True
    truncated = len(patch.encode()) > 2 * MiB
    return {
        "path": path,
        "status": row["status"],
        "previousPath": row.get("previousPath"),
        "staged": row["staged"],
        "unstaged": row["unstaged"],
        "additions": None
        if binary
        else sum(
            l.startswith("+") and not l.startswith("+++") for l in patch.splitlines()
        ),
        "deletions": None
        if binary
        else sum(
            l.startswith("-") and not l.startswith("---") for l in patch.splitlines()
        ),
        "binary": binary,
        "truncated": truncated,
        "patch": None if binary or truncated else patch,
        "originalText": None if binary else original,
        "modifiedText": None if binary else modified,
    }


def invoke(operation, inp):
    if not isinstance(inp, dict):
        fail(400, "invalid_input", "input must be an object")
    if operation == "git.discover":
        return discover(cwd_for(inp.get("cwd", "")) if inp.get("cwd") else None)
    if not installed():
        fail(503, "git_unavailable", "Git is not installed")
    cwd = cwd_for(inp.get("cwd", ""))
    if operation == "git.execute" or operation in GIT_BINDINGS:
        return execute(cwd, inp, GIT_BINDINGS.get(operation))
    if operation.startswith("git.") and operation[4:] in STRUCTURED:
        return structured(operation[4:], cwd, inp)
    fail(404, "runtime_operation_unsupported", "unknown Git operation")
