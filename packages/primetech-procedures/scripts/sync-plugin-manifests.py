#!/usr/bin/env python3
"""Generate every host plugin manifest from one canonical source.

Edit these (never the generated files):
  plugin.json   identity, branding, listing copy, keywords (Agent Plugins 1.0)
  package.json  version, license, repository

Generated:
  .codex-plugin/plugin.json   OpenAI / Codex / ChatGPT
  .claude-plugin/plugin.json  Claude
  companion.json              only its `plugin` identity block (name, display_name, version)

Usage: sync-plugin-manifests.py [--check]   (--check exits 1 when anything is stale)
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def read(rel: str) -> dict:
    return json.loads((ROOT / rel).read_text())


def dump(data: dict) -> str:
    return json.dumps(data, indent=2, ensure_ascii=False) + '\n'


def repository_url(pkg: dict) -> str:
    repo = pkg.get('repository', '')
    url = repo.get('url', '') if isinstance(repo, dict) else repo
    return re.sub(r'\.git$', '', re.sub(r'^git\+', '', url))


def build() -> dict[str, str]:
    pkg = read('package.json')
    plugin = read('plugin.json')
    plugin['version'] = pkg['version']
    plugin['license'] = pkg['license']
    plugin['repository'] = repository_url(pkg)
    plugin['author'].pop('email', None)  # shipped manifests carry no personal contact data
    if not re.fullmatch(r'[a-z0-9.-]{1,64}', plugin['name']):
        raise SystemExit(f"Invalid plugin name: {plugin['name']}")
    shared = ('name', 'version', 'description', 'author', 'keywords')
    codex = {'interface': plugin['extensions']['com.openai']['interface'],
             **{key: plugin[key] for key in shared}, 'skills': './skills'}
    claude = {key: plugin[key] for key in (*shared, 'homepage', 'repository', 'license')}
    companion = read('companion.json')
    companion['plugin'].update(name=plugin['name'], display_name=codex['interface']['displayName'], version=plugin['version'])
    return {
        'plugin.json': dump(plugin),
        '.codex-plugin/plugin.json': dump(codex),
        '.claude-plugin/plugin.json': dump(claude),
        'companion.json': dump(companion),
    }


def main() -> int:
    check = '--check' in sys.argv[1:]
    stale = []
    for rel, text in build().items():
        path = ROOT / rel
        if path.exists() and path.read_text() == text:
            continue
        stale.append(rel)
        if not check:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text)
    if check and stale:
        print('Stale generated manifests (run `npm run sync:plugin`): ' + ', '.join(stale), file=sys.stderr)
        return 1
    print(json.dumps({'ok': True, 'checked' if check else 'updated': stale if not check else list(build())}))
    return 0


if __name__ == '__main__':
    sys.exit(main())
