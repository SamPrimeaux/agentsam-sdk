"""Native filesystem wire contract shared with the Go machine daemon."""
import base64
import fnmatch
import hashlib
import os
import re
import shutil
import stat
import tempfile
import threading
import time
from datetime import datetime, timezone
from pathlib import Path

class FilesystemError(ValueError):
    def __init__(self, status, code, message):
        super().__init__(message)
        self.status, self.code = status, code

def fail(status, code, message):
    raise FilesystemError(status, code, message)

def integer(value, default, low, high):
    try:
        return max(low, min(high, int(value)))
    except (TypeError, ValueError):
        return default

def resolve(data, key="path"):
    raw = str(data.get(key) or ".").strip()
    if not raw or "\0" in raw or len(raw)>4096:
        fail(400, "filesystem_path_invalid", "Invalid operating-system path")
    p = Path(raw).expanduser()
    return Path(os.path.abspath(p if p.is_absolute() else Path(data.get("base") or Path.home()).expanduser() / p))

def digest(data):
    return hashlib.sha256(data).hexdigest()

def hash_file(p):
    h = hashlib.sha256()
    with p.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()

def entry(p):
    s = p.lstat()
    kind = "symlink" if p.is_symlink() else "directory" if p.is_dir() else "file" if p.is_file() else "other"
    out = dict(path=str(p), name=p.name, kind=kind, bytes=s.st_size, mode=stat.filemode(s.st_mode),
               modified_at=datetime.fromtimestamp(s.st_mtime, timezone.utc).isoformat(), is_symlink=p.is_symlink())
    if p.is_symlink():
        out["target"] = os.readlink(p)
    return out

def content(data):
    text = data.get("content", "")
    if not isinstance(text, str):
        fail(400, "filesystem_content_invalid", "content must be a string")
    try:
        if data.get("encoding", "text") == "base64":
            result = base64.b64decode(text, validate=True)
        elif data.get("encoding", "text") == "text":
            result = text.encode()
        else:
            raise ValueError("encoding")
    except ValueError:
        fail(400, "filesystem_content_invalid", "Invalid encoding or content")
    if len(result) > 32*1024*1024:
        fail(413, "filesystem_file_too_large", "Write exceeds 32 MiB")
    return result

def check_version(p, expected):
    if expected and (not p.is_file() or hash_file(p).lower() != str(expected).lower()):
        fail(409, "version_conflict", "File changed since it was read")

def atomic_write(p, data, mode):
    fd, name = tempfile.mkstemp(dir=p.parent, prefix=".agentsam-write-")
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(data)
            os.fchmod(f.fileno(), mode)
        os.replace(name, p)
    finally:
        if os.path.exists(name):
            os.unlink(name)

OPS = ("list", "read", "stat", "hash", "write", "create", "patch", "rename", "remove", "mkdir", "search", "preview")

_mutation_lock = threading.RLock()

def invoke(op, data):
    if op in ("write","create","patch","rename","remove","mkdir"):
        with _mutation_lock:
            return _invoke(op, data)
    return _invoke(op,data)

def _invoke(op, data):
    if op == "capabilities":
        return dict(schema="agentsam.machine-fs.v1", engine="agentsamd-python-fs-v1", operations=list(OPS),
                    path_model="operating_system", workspace_required=False, symlink_policy="operating_system", permissions="daemon_process_user")
    p = resolve(data)
    result = dict(ok=True, path=str(p))
    expected = data.get("expected_sha256")
    if op == "stat":
        return dict(ok=True, entry=entry(p))
    if op == "hash":
        return dict(result, sha256=hash_file(p), bytes=p.stat().st_size)
    if op in ("read", "preview"):
        cap = integer(data.get("max_bytes"), 32*1024*1024, 1, 128*1024*1024)
        if not p.is_file():
            fail(400, "filesystem_not_file", "Path is not a regular file")
        with p.open("rb") as f:
            raw = f.read(cap+1)
        if len(raw)>cap:
            fail(413, "filesystem_file_too_large", "File exceeds requested read limit")
        enc = data.get("encoding", "base64" if op=="preview" else "text")
        try:
            value = base64.b64encode(raw).decode() if enc=="base64" else raw.decode() if enc=="text" else None
        except UnicodeDecodeError:
            fail(415, "filesystem_not_text", "Request base64 for non-UTF-8 content")
        if value is None:
            fail(400, "filesystem_encoding_invalid", "Encoding must be text or base64")
        return dict(result, encoding=enc, content=value, bytes=len(raw), sha256=digest(raw), version=digest(raw), mtime=int(p.stat().st_mtime*1000))
    if op == "list":
        depth=integer(data.get("depth"),1,1,10); limit=integer(data.get("limit"),500,1,5000)
        if not p.is_dir():
            fail(400,"filesystem_not_directory","Path is not a directory")
        out=[]
        for root, dirs, files in os.walk(p):
            dirs.sort(); files.sort()
            level=len(Path(root).relative_to(p).parts)+1
            for name in sorted(dirs+files):
                item=Path(root)/name
                value=entry(item)
                if str(data.get("hash","")).lower() in ("1","true") and item.is_file():
                    value["content_hash"]=hash_file(item)
                out.append(value)
                if len(out)>limit: break
            if len(out)>limit: break
            if level>=depth: dirs.clear()
        return dict(ok=True, root=str(p), entries=out[:limit], depth=depth, limit=limit, truncated=len(out)>limit)
    if op == "search":
        q=str(data.get("q") or "").strip()
        mode=data.get("mode","name")
        if not q or mode not in ("name","content"):
            fail(400,"search_query_required" if not q else "search_mode_invalid","Provide a query and name or content mode")
        flags=0 if str(data.get("case_sensitive","")).lower() in ("1","true") else re.IGNORECASE
        try: pattern=re.compile(q if str(data.get("regex","")).lower() in ("1","true") else re.escape(q),flags)
        except re.error: fail(400,"search_regex_invalid","Invalid regex")
        limit=integer(data.get("limit"),100,1,1000); offset=integer(data.get("offset"),0,0,1000000)
        deadline=time.monotonic()+integer(data.get("timeout_ms"),5000,1,15000)/1000
        matches=[]; scanned=0; timed_out=False
        for root, dirs, files in os.walk(p):
            if str(data.get("hidden","")).lower() not in ("1","true"):
                dirs[:]=[x for x in dirs if not x.startswith(".")]
                files=[x for x in files if not x.startswith(".")]
            dirs.sort(); files.sort()
            for name in sorted((dirs+files) if mode=="name" else files):
                if time.monotonic()>deadline: timed_out=True; break
                candidate=Path(root)/name
                if data.get("include") and not fnmatch.fnmatch(name,str(data["include"])): continue
                if mode=="name":
                    if pattern.search(name):
                        matches.append(dict(path=str(candidate),kind="directory" if candidate.is_dir() else "file",name=name))
                elif candidate.is_file() and not candidate.is_symlink():
                    try:
                        if candidate.stat().st_size>1024*1024: continue
                        for n,line in enumerate(candidate.read_text(encoding="utf-8").splitlines(),1):
                            if pattern.search(line): matches.append(dict(path=str(candidate),line=n,text=line[:500],kind="file",name=name))
                            if len(matches)>offset+limit: break
                    except (OSError,UnicodeError): continue
                scanned+=1
                if len(matches)>offset+limit: break
            if timed_out or len(matches)>offset+limit: break
        return dict(ok=True,root=str(p),mode=mode,query=q,matches=matches[offset:offset+limit],count=len(matches[offset:offset+limit]),next_offset=offset+len(matches[offset:offset+limit]),truncated=len(matches)>offset+limit or timed_out,timed_out=timed_out,files_scanned=scanned)
    if op in ("create","write","patch"):
        # Resolve symlinks for writes so an atomic replacement does not silently replace a link.
        if p.is_symlink(): p=p.resolve(strict=True)
        exists=p.exists()
        if op=="create":
            raw=content(data)
            with p.open("xb") as f: f.write(raw)
        elif op=="write":
            raw=content(data)
            if expected: check_version(p,expected)
            elif exists and data.get("overwrite") is not True:
                fail(409,"filesystem_already_exists","Existing file requires expected_sha256 or overwrite=true")
            atomic_write(p,raw,stat.S_IMODE(p.stat().st_mode) if exists else integer(data.get("mode"),0o644,0,0o777))
        else:
            if not expected: fail(409,"version_conflict","Patch requires expected_sha256")
            check_version(p,expected)
            old=data.get("old_text"); new=data.get("new_text")
            if not isinstance(old,str) or not old or not isinstance(new,str): fail(400,"filesystem_patch_invalid","old_text and new_text required")
            try: current=p.read_bytes().decode("utf-8")
            except UnicodeError: fail(415,"filesystem_not_text","Patch requires UTF-8")
            count=current.count(old)
            if count!=1: fail(409,"filesystem_patch_not_found" if count==0 else "filesystem_patch_ambiguous","Patch anchor must occur exactly once")
            raw=current.replace(old,new,1).encode()
            atomic_write(p,raw,stat.S_IMODE(p.stat().st_mode))
        return dict(result,bytes=len(raw),sha256=digest(raw),**({"created":True} if op=="create" else {"written":True,**({"patched":True} if op=="patch" else {})}))
    if op=="mkdir":
        p.mkdir(parents=data.get("recursive") is True,exist_ok=data.get("recursive") is True,mode=integer(data.get("mode"),0o755,0,0o777))
        return dict(result,created=True)
    if op=="rename":
        if not data.get("new_path"): fail(400,"filesystem_path_invalid","new_path required")
        dest=resolve(data,"new_path")
        check_version(p,expected)
        if os.path.lexists(dest) and data.get("overwrite") is not True: fail(409,"filesystem_already_exists","Destination already exists")
        p.rename(dest)
        return dict(result,new_path=str(dest),renamed=True)
    if op=="remove":
        check_version(p,expected)
        if p.is_dir() and not p.is_symlink():
            if data.get("recursive") is True: shutil.rmtree(p)
            else: p.rmdir()
        else: p.unlink()
        return dict(result,removed=True)
    fail(404,"unsupported_operation","Unknown filesystem operation")
