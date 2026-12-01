#!/usr/bin/env python3
"""Generate idempotent font catalog upserts from the R2 manifest.

Preferred ongoing sync: POST /api/fonts/sync (superadmin-only; reads the manifest
from the THEME_STORE binding and updates inneranimalmedia-business directly).

Offline/manual fallback:
  python3 apps/local-studio/scripts/fonts_catalog_seed.py --manifest <url-or-path> --bucket theme-store > /tmp/fonts_catalog_seed.sql
  npx wrangler d1 execute inneranimalmedia-business --remote --config apps/local-studio/backend/wrangler.jsonc --file /tmp/fonts_catalog_seed.sql

Do not overwrite numbered migration files with regenerated seed output.
Stdlib only. Bucket IDs are resolved by name in SQL, never baked into the seed.
"""
import argparse, json, sys, urllib.request

ap = argparse.ArgumentParser()
ap.add_argument("--manifest", required=True, help="manifest.json URL or file path")
ap.add_argument("--bucket", required=True, help="r2_buckets.bucket_name that holds the files")
ap.add_argument("--source", default="fontsource", choices=["fontsource", "upload", "external"])
args = ap.parse_args()

if args.manifest.startswith(("http://", "https://")):
    request = urllib.request.Request(
        args.manifest,
        headers={"User-Agent": "AgentSam-FontCatalog/1.0", "Accept": "application/json"},
    )
    with urllib.request.urlopen(request) as r:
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
        # Keep the variable flag even when the family has non-weight axes.
        # A numeric-weight file gets a wght range only when it is the family's
        # single file weight; static multi-weight families must remain discrete.
        minimum, maximum = min(fam["weights"]), max(fam["weights"])
        if minimum < maximum:
            span = f"{minimum} {maximum}"
            has_wght_file = any(str(v.get("weight")) == "wght" for v in variants)
            numeric_weights = {str(v.get("weight")) for v in variants if str(v.get("weight", "")).isdigit()}
            apply_numeric_range = not has_wght_file and len(numeric_weights) == 1
            for v in variants:
                if str(v.get("weight")) == "wght" or apply_numeric_range:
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
