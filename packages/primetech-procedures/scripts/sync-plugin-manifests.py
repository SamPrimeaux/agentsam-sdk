#!/usr/bin/env python3
"""Generate every host plugin manifest from one canonical source.

Edit these (never the generated files):
  plugin.json   identity, branding, listing copy, keywords (Agent Plugins 1.0)
  package.json  version, license, repository

Generated:
  .codex-plugin/plugin.json   OpenAI / Codex / ChatGPT
  .claude-plugin/plugin.json  Claude
  companion.json              only its `plugin` identity block (name, display_name, version)
  companion.json              the companion roster: each companion's avatar and scenes are filled from
                              its canonical workstation manifest, and the art is copied to
                              assets/companion/<id>/ (skipped when the canonical art folder is absent,
                              e.g. when this script runs from the published package)

Usage: sync-plugin-manifests.py [--check]   (--check exits 1 when anything is stale)
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ART_ROOT = ROOT.parents[1] / 'assets' / 'brand' / 'inneranimal-companions' / 'v1'


def workstation_dir(companion_id: str) -> Path:
    """Newest canonical workstation version for a companion (workstation/v1, v2, ...); new art needs no script edit."""
    base = ART_ROOT / companion_id / 'workstation'
    versions = sorted(((int(m.group(1)), path) for path in base.glob('v*')
                       if (m := re.fullmatch(r'v(\d+)', path.name)) and (path / 'manifest.json').is_file()))
    if not versions:
        raise SystemExit(f"No canonical workstation art for companion '{companion_id}' under {base}")
    return versions[-1][1]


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
    companion = generated_companion(plugin['name'], codex['interface']['displayName'], plugin['version'])
    return {
        'plugin.json': dump(plugin),
        '.codex-plugin/plugin.json': dump(codex),
        '.claude-plugin/plugin.json': dump(claude),
        'companion.json': dump(companion),
    }


def generated_companion(name: str, display_name: str, version: str) -> dict:
    """companion.json with the plugin identity and each companion's art filled in from its canonical manifest.

    Every state in the manifest ships, in manifest order. Adding a companion, a scene or a new workstation
    version to the canonical art folder is enough; nothing here lists them.
    """
    companion = read('companion.json')
    companion['plugin'].update(name=name, display_name=display_name, version=version)
    if not ART_ROOT.is_dir():
        return companion
    for entry in companion['companions']:
        manifest = json.loads((workstation_dir(entry['id']) / 'manifest.json').read_text())
        base = f"assets/companion/{entry['id']}"
        entry['frame_size'] = manifest['size']
        entry['avatar'] = f"{base}/{manifest['avatar']}"
        entry['scenes'] = {
            state: {'src': f"{base}/{spec['src']}",
                    **{key: spec[key] for key in ('frames', 'plays', 'durationMs', 'label', 'reactsTo') if key in spec}}
            for state, spec in manifest['states'].items()
        }
    return companion


def sync_companion_art(check: bool) -> list[str]:
    """Mirror each companion's art from the canonical brand folder; return stale or orphaned targets."""
    if not ART_ROOT.is_dir():
        return []
    plugin = read('plugin.json')
    companion = generated_companion(plugin['name'], plugin['extensions']['com.openai']['interface']['displayName'], read('package.json')['version'])
    stale = []
    for entry in companion['companions']:
        source_dir = workstation_dir(entry['id'])
        wanted = {entry['avatar'], *(scene['src'] for scene in entry['scenes'].values())}
        for rel in sorted(wanted):
            source, target = source_dir / Path(rel).name, ROOT / rel
            if not source.is_file():
                raise SystemExit(f'Missing canonical companion art: {source}')
            if target.is_file() and target.read_bytes() == source.read_bytes():
                continue
            stale.append(rel)
            if not check:
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(source.read_bytes())
        # art a renamed or retired scene left behind in this generated folder must not ship
        for leftover in sorted((ROOT / 'assets' / 'companion' / entry['id']).glob('*')):
            rel = leftover.relative_to(ROOT).as_posix()
            if rel not in wanted:
                stale.append(rel)
                if not check:
                    leftover.unlink()
    return stale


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
    stale.extend(sync_companion_art(check))
    if check and stale:
        print('Stale generated manifests (run `npm run sync:plugin`): ' + ', '.join(stale), file=sys.stderr)
        return 1
    print(json.dumps({'ok': True, 'checked' if check else 'updated': stale if not check else list(build())}))
    return 0


if __name__ == '__main__':
    sys.exit(main())
