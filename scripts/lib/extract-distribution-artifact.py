"""Inspect first-party release archives without executing or trusting their members."""
import shutil
import stat
import sys
import tarfile
import zipfile
from pathlib import Path

archive, dest = Path(sys.argv[1]), Path(sys.argv[2])
seen = set()
total = 0
MAX_ENTRY = 256 * 1024 * 1024
MAX_TOTAL = 2 * 1024 * 1024 * 1024

def save(name, size, source):
    global total
    parts = name.split("/")
    if (not name or "\\" in name or any(not p or p in (".", "..") or ":" in p for p in parts)
            or any(ord(c) < 32 for c in name) or name in seen):
        raise ValueError("invalid or duplicate archive member")
    if size < 0 or size > MAX_ENTRY or total + size > MAX_TOTAL:
        raise ValueError("archive expansion limit exceeded")
    seen.add(name)
    total += size
    output = dest.joinpath(*parts)
    output.parent.mkdir(parents=True, exist_ok=True)
    with source, output.open("xb") as target:
        shutil.copyfileobj(source, target, 1024 * 1024)
    if output.stat().st_size != size:
        raise ValueError("archive member size mismatch")

if archive.suffix == ".whl":
    with zipfile.ZipFile(archive) as z:
        for member in z.infolist():
            if member.is_dir():
                continue
            kind = stat.S_IFMT(member.external_attr >> 16)
            if kind not in (0, stat.S_IFREG):
                raise ValueError("non-regular archive member")
            save(member.filename, member.file_size, z.open(member))
else:
    with tarfile.open(archive, "r:*") as t:
        for member in t:
            if member.isdir():
                continue
            if not member.isfile() or member.issparse():
                raise ValueError("non-regular archive member")
            save(member.name, member.size, t.extractfile(member))

if not seen:
    raise ValueError("empty distribution archive")
