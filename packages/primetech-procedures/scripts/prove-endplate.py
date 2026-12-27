#!/usr/bin/env python3
"""Reliability proof for cad.motor-bearing-end-plate: repeated and parallel runs with no tool env vars.

Usage: python3 prove-endplate.py [--runs 10] [--parallel 4]
Each run is checked for exit status, geometry and G-code checks, zip integrity against its manifest,
identical manufacturing outputs across runs, and an independent agentsam-occt reading of the STEP.
"""
from __future__ import annotations

import argparse, hashlib, json, os, re, shutil, subprocess, sys, tempfile, time, zipfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

PROCEDURE = Path(__file__).resolve().parent.parent / "procedures" / "cad.motor-bearing-end-plate" / "run.py"
PART = "motor-bearing-end-plate-candidate-150mm"
STABLE = ("toolpath-unverified.nc", "toolpath.json", "drawing.svg", "toolpath-preview.svg", PART + ".stl")

def run(project: Path, **extra):
    env = {"HOME": str(Path.home()), "PATH": "/usr/bin:/bin", "PYTHONDONTWRITEBYTECODE": "1", **extra}
    started = time.time()
    done = subprocess.run([sys.executable, "-B", str(PROCEDURE), '{"variant":"candidate-150mm"}'],
                          cwd=project, env=env, capture_output=True, text=True, timeout=600)
    return done.returncode, json.loads(done.stdout.strip().splitlines()[-1]), time.time() - started

def occt_binary():
    found = os.environ.get("AGENTSAM_OCCT_BIN") or shutil.which("agentsam-occt")
    local = Path.home() / ".agentsam" / "bin" / "agentsam-occt"
    return found or (str(local) if local.is_file() else None)

def check(project: Path, occt):
    code, result, seconds = run(project)
    assert code == 0 and result["ok"], f"run failed: {result.get('error')} {result.get('details')}"
    checks = result["verification"]
    assert checks["geometry_checks_pass"] and checks["toolpath_checks_pass"], "checks failed"
    out = project / result["artifact_directory"]
    manifest = json.loads((out / "delivery-manifest.json").read_text())
    with zipfile.ZipFile(out / result["delivery"]["zip_name"]) as archive:
        assert archive.testzip() is None, "corrupt zip"
        for row in manifest["files"]:
            assert hashlib.sha256(archive.read(row["name"])).hexdigest() == row["sha256"], "hash mismatch " + row["name"]
    step = out / (PART + ".step")
    volume = json.loads((out / "verification.json").read_text())["native_metrics"]["volume_mm3"]
    if occt:
        done = subprocess.run([occt, "--inspect", str(step)], capture_output=True, text=True, timeout=60)
        receipt = json.loads(re.findall(r"^AGENTSAM_RESULT=(.*)$", done.stdout, re.M)[-1])
        assert receipt["ok"] and abs(receipt["volume_mm3"] - volume) < 1e-3, f"OCCT volume {receipt} != {volume}"
    hashes = {name: hashlib.sha256((out / name).read_bytes()).hexdigest() for name in STABLE}
    return {"seconds": seconds, "volume": round(volume, 3), "files": len(manifest["files"]), "hashes": hashes,
            "geometry": checks["geometry_check_count"], "gcode": checks["toolpath_check_count"]}

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--runs", type=int, default=10)
    parser.add_argument("--parallel", type=int, default=4)
    args = parser.parse_args()
    occt = occt_binary()
    failures, rows = [], []
    with tempfile.TemporaryDirectory(prefix="endplate-proof-") as root:
        def attempt(label):
            project = Path(root) / label.split("#")[0]
            project.mkdir(exist_ok=True)
            try:
                row = check(project, occt)
                rows.append(row)
                print(f"PASS  {label:<16} {row['seconds']:5.1f}s  volume {row['volume']}  {row['files']} files", flush=True)
            except Exception as exc:
                failures.append(label)
                print(f"FAIL  {label:<16} {exc}", flush=True)
        for index in range(args.runs):
            attempt(f"run-{index + 1}")
        attempt("run-1#rerun")
        started = time.time()
        with ThreadPoolExecutor(args.parallel) as pool:
            list(pool.map(attempt, [f"parallel-{i + 1}" for i in range(args.parallel)]))
        wall = time.time() - started
        broken = Path(root) / "broken"
        broken.mkdir()
        code, result, _ = run(broken, AGENTSAM_FREECAD_PYTHON=str(broken / "missing"))
        if code != 0 and result["ok"] is False:
            print(f"PASS  failure is loud   exit {code}, {result['error']}")
        else:
            failures.append("failure signal")
            print("FAIL  broken setup reported success")
    if rows:
        for key in ("volume", "files", "hashes", "geometry", "gcode"):
            if any(row[key] != rows[0][key] for row in rows):
                failures.append("drift in " + key)
        times = sorted(row["seconds"] for row in rows[: args.runs + 1])
        print(f"\n{len(rows)} builds ok, median {times[len(times) // 2]:.1f}s, worst {times[-1]:.1f}s, "
              f"{args.parallel} in parallel took {wall:.1f}s")
        print(f"checks per build: {rows[0]['geometry']} geometry, {rows[0]['gcode']} G-code; "
              f"OCCT cross-check: {'on' if occt else 'OFF (agentsam-occt not found)'}")
    print("RESULT:", "FAILED " + ", ".join(failures) if failures else "identical outputs every time, no failures")
    return 1 if failures else 0

if __name__ == "__main__":
    raise SystemExit(main())
