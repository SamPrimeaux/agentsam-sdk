#!/usr/bin/env python3
"""Turn a fonts manifest.json into idempotent INSERT ... ON CONFLICT SQL for the `fonts` table.

  python3 scripts/d1/fonts_catalog_seed.py --manifest <url-or-path> --bucket theme-store > seed.sql
  npx wrangler d1 execute <db> --remote --file seed.sql

Re-run any time the manifest changes; existing rows are updated in place.
Stdlib only. The bucket is resolved by name inside SQL, so no ids are baked in.
"""
import argparse, json, sys, urllib.request

ap = argparse.ArgumentParser()
ap.add_argument("--manifest", required=True, help="manifest.json URL or file path")
ap.add_argument("--bucket", required=True, help="r2_buckets.bucket_name that holds the files")
ap.add_argument("--source", default="fontsource", choices=["fontsource", "upload", "external"])
args = ap.parse_args()

if args.manifest.startswith(("http://", "https://")):
    with urllib.request.urlopen(args.manifest) as r:
        manifest = json.load(r)
else:
    with open(args.manifest) as f:
        manifest = json.load(f)

q = lambda s: "NULL" if s is None else "'" + str(s).replace("'", "''") + "'"
bucket = f"(SELECT id FROM r2_buckets WHERE bucket_name = {q(args.bucket)})"

out = [f"-- {len(manifest['families'])} families from {manifest.get('source','manifest')} manifest ({manifest.get('updated_at','')})"]
for fam in manifest["families"]:
    variants = [{k: f[k] for k in ("key", "subset", "weight", "style", "bytes", "sha256") if k in f} for f in fam["files"]]
    if fam.get("variable") and fam.get("weights"):
        # Variable files cover a range; @font-face needs it as "min max".
        span = f"{min(fam['weights'])} {max(fam['weights'])}"
        for v in variants:
            if v.get("weight") == "wght":
                v["range"] = span
    vj = json.dumps(variants, separators=(",", ":"))
    out.append(
        "INSERT INTO fonts (id, account_id, slug, family, category, source, bucket_id, variable, variants_json, license, license_key)\n"
        f"VALUES ({q('fnt_' + fam['id'])}, NULL, {q(fam['id'])}, {q(fam['family'])}, {q(fam['category'])}, {q(args.source)}, {bucket}, {1 if fam.get('variable') else 0}, {q(vj)}, {q(fam.get('license'))}, {q(fam.get('license_key'))})\n"
        "ON CONFLICT(id) DO UPDATE SET family = excluded.family, category = excluded.category, source = excluded.source, "
        "bucket_id = excluded.bucket_id, variable = excluded.variable, variants_json = excluded.variants_json, "
        "license = excluded.license, license_key = excluded.license_key, updated_at = datetime('now');"
    )
sys.stdout.write("\n".join(out) + "\n")
