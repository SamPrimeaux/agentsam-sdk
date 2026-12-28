import assert from 'node:assert/strict';
import { describe, it, before } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  getCliCommand,
  listCliCommands,
  printAssistTip,
  suggestCliCommands,
} from '../../src/cli/command-catalog.js';
import { parsePastedPaths, classifyMaterial, inspectArchive, stageMaterials } from '../../src/indexing/ingest/materials.js';
import { ensureSeedOperations, getSamOperation, AgentSamClient } from '../../src/sam/index.js';
import { getSkill, loadSkill } from '../../src/skills/index.js';
import { resolveHelpTopic, renderHelpOverview } from '../../src/ui/cli/help.js';
import { runCodebaseindexIngest } from '../../src/commands/codebaseindex.js';
import { buildInventory } from '../../src/indexing/ingest/inventory.js';

describe('CLI command catalog assist', () => {
  it('maps ingest alias to codebaseindex with skill tip', () => {
    const entry = getCliCommand('ingest');
    assert.equal(entry?.id, 'codebaseindex');
    assert.equal(entry?.skill, 'agentsam-codebaseindex');
    assert.equal(entry?.operation, 'codebaseindex.ingest');
  });

  it('prints tip: use skill for every catalogued command', () => {
    const chunks = [];
    for (const entry of listCliCommands()) {
      if (!entry.skill) continue;
      printAssistTip(entry, { write: (s) => chunks.push(s) });
    }
    const text = chunks.join('');
    assert.match(text, /tip: use skill agentsam-codebaseindex/);
    assert.match(text, /tip: use skill agentsam-app-fundamentals/);
  });

  it('suggests commands for typos', () => {
    const hits = suggestCliCommands('codebase');
    assert.ok(hits.some((h) => h.id === 'codebaseindex'));
  });
});

describe('material paste/drop intake', () => {
  it('parses pasted multi-path text', () => {
    const paths = parsePastedPaths('/tmp/a.tar.gz\n"./site build"/index.html  screenshot.png');
    assert.ok(paths.includes('/tmp/a.tar.gz'));
    assert.ok(paths.some((p) => p.includes('index.html') || p.endsWith('screenshot.png')));
  });

  it('stages html and classifies archives', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-ingest-'));
    const html = path.join(root, 'page.html');
    fs.writeFileSync(html, '<html><body>hi</body></html>');
    const classified = classifyMaterial(html);
    assert.equal(classified.kind, 'document');

    const tarPath = path.join(root, 'site.tar');
    const bundle = path.join(root, 'bundle');
    fs.mkdirSync(bundle);
    fs.writeFileSync(path.join(bundle, 'index.html'), '<html>build</html>');
    fs.writeFileSync(path.join(bundle, 'clip.mp4'), Buffer.alloc(1024, 7));
    execFileSync('tar', ['-cf', tarPath, '-C', bundle, '.']);

    const inspection = inspectArchive(tarPath);
    assert.equal(inspection.entries_total, 3);
    assert.equal(inspection.entries.find((entry) => entry.path.endsWith('index.html'))?.selected, true);
    assert.equal(inspection.entries.find((entry) => entry.path.endsWith('clip.mp4'))?.reason, 'asset_inventory_only');

    const staged = stageMaterials({ root, materials: [html, tarPath] });
    assert.equal(staged.schema, 'agentsam.ingest.materials.v2');
    assert.ok(staged.include.length >= 1);
    const archive = staged.items.find((item) => item.kind === 'archive');
    assert.equal(archive?.status, 'mined');
    assert.equal(archive?.extract?.mined_files, 1);
    assert.ok(archive?.extract?.skipped.some((entry) => entry.path.endsWith('clip.mp4')));
    assert.ok(fs.existsSync(path.join(archive.stage, 'index.html')));
    assert.equal(fs.existsSync(path.join(archive.stage, 'clip.mp4')), false);
    assert.ok(fs.existsSync(path.join(root, staged.stage_root, 'manifest.json')));
  });
});

describe('codebaseindex SAM primitive', () => {
  before(() => ensureSeedOperations());

  it('registers codebaseindex.ingest', () => {
    const op = getSamOperation('codebaseindex.ingest');
    assert.ok(op);
    assert.equal(op.execution.model, 'optional');
    assert.deepEqual(op.cli.command[0], ['codebaseindex']);
  });

  it('skill agentsam-codebaseindex loads', () => {
    assert.ok(getSkill('ingest'));
    const loaded = loadSkill('agentsam-codebaseindex');
    assert.match(loaded.instructions, /codebaseindex\.ingest/);
    assert.match(loaded.instructions, /sam\.codebaseindex\.index\.run/);
  });

  it('describe + discover surface ingest', async () => {
    const sam = new AgentSamClient();
    const info = await sam.describe('codebaseindex.ingest');
    assert.equal(info.ok, true);
    const found = await sam.discover({ query: 'ingest archive embedding' });
    assert.ok(found.operations.some((c) => c.id === 'codebaseindex.ingest'));
  });

  it('plan-only ingest via invoke (repo allowlist)', async () => {
    const sam = new AgentSamClient({ authorizeCapability: async () => true });
    const result = await sam.invoke('codebaseindex.ingest', {
      root: process.cwd(),
      include: ['src/sam'],
      exclude: ['node_modules', '.git'],
      embeddingChoice: 'none',
      planOnly: true,
    });
    assert.equal(result.ok, true);
    assert.equal(result.data?.pipeline, 'sam.codebaseindex.index.run');
    assert.equal(result.data?.mode, 'plan');
  });
});

describe('codebaseindex real execution', () => {
  it('publishes, smoke-searches, completes the graph, and returns portable paths', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-codebaseindex-run-'));
    fs.mkdirSync(path.join(root, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(root, 'src', 'demo.js'),
      'export function hello() { return "hello AgentSam"; }\n',
    );

    const result = await runCodebaseindexIngest({
      root,
      storage: 'sqlite',
      include: ['src'],
      exclude: [],
      embeddingChoice: 'none',
      embed: false,
      planOnly: false,
    });

    assert.equal(result.mode, 'run');
    assert.equal(result.root, '.');
    assert.equal(result.inventory.root, '.');

    assert.equal(result.index.published, true);
    assert.equal(result.job_graph.status, 'completed');
    assert.equal(result.job_graph.current, null);
    assert.equal(
      result.job_graph.nodes.find((node) => node.id === 'embedding.generate')?.status,
      'skipped',
    );
    assert.equal(
      result.job_graph.nodes.find((node) => node.id === 'search.smoke')?.status,
      'done',
    );

    assert.equal(
      result.search_smoke.generation_id,
      result.index.generation_id,
    );
    assert.ok(result.search_smoke.sources_included >= 1);
  });
  it('executes a declared Vectorize lane through the Worker binding before publish', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-codebaseindex-vectorize-'));
    fs.mkdirSync(path.join(root, 'src'), { recursive: true });
    fs.writeFileSync(path.join(root, 'src', 'demo.js'), 'export const vectorized = true;\n');
    fs.writeFileSync(path.join(root, 'wrangler.toml'), [
      'name = \"customer-worker\"',
      '[[vectorize]]',
      'binding = \"MY_VECTORS\"',
      'index_name = \"customer-code-index\"',
      '',
    ].join('\n'));
    const upserts = [];
    const workerBinding = {
      async upsert(records) { upserts.push(records); return { mutationId: 'fixture' }; },
      async query() { return { matches: [] }; },
      async getByIds(ids) { return ids.map(id => ({ id })); },
      async deleteByIds() { return { mutationId: 'fixture-delete' }; },
    };

    const result = await runCodebaseindexIngest({
      root,
      storage: 'sqlite',
      include: ['src'],
      exclude: [],
      embeddingChoice: 'fixture|deterministic|3',
      embed: true,
      vectors: 'vectorize',
      workerBinding,
      planOnly: false,
    });

    assert.equal(result.index.published, true);
    assert.equal(result.index.vector_upsert?.transport, 'worker_binding');
    assert.equal(result.storage_lanes.vectors, 'vectorize');
    assert.equal(upserts.length, 1);
    assert.ok(upserts[0].length >= 1);
    assert.equal(upserts[0][0].values.length, 3);
    const config = JSON.parse(fs.readFileSync(path.join(root, '.agentsam', 'knowledge.json'), 'utf8'));
    assert.equal(config.lane.backend, 'cloudflare_vectorize');
    assert.equal(config.lane.binding, 'MY_VECTORS');
    assert.equal(config.lane.index, 'customer-code-index');
  });
});

describe('catalog-driven help', () => {
  it('resolves ingest topic from catalog', () => {
    const topic = resolveHelpTopic('ingest');
    assert.ok(topic);
    assert.ok(topic.rows.some(([cmd]) => cmd.includes('codebaseindex')));
  });

  it('overview points to skill guidance without promising unconditional command tips', () => {
    const text = renderHelpOverview('2.6.3');
    assert.match(text, /Skill guidance: agentsam skills/);
    assert.doesNotMatch(text, /Every command prints|tip: use skill/);
    assert.match(text, /command catalog/i);
  });
});

describe('Cargo workspace inventory', () => {
  it('treats workspace members as source and keeps generated/operational state out of the starting scope', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-cargo-workspace-'));
    try {
      fs.writeFileSync(path.join(root, 'Cargo.toml'), `[workspace]
members = [
  "core",
  "worker",
]
resolver = "2"
`);
      for (const crate of ['core', 'worker']) {
        fs.mkdirSync(path.join(root, crate, 'src'), { recursive: true });
        fs.writeFileSync(path.join(root, crate, 'Cargo.toml'), `[package]
name = "${crate}"
version = "0.1.0"
edition = "2024"
`);
        fs.writeFileSync(path.join(root, crate, 'src', 'lib.rs'), `pub fn ${crate}_value() -> u32 { 1 }
`);
      }
      fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
      fs.writeFileSync(path.join(root, 'docs', 'README.md'), '# docs\n');
      fs.mkdirSync(path.join(root, 'target'), { recursive: true });
      fs.writeFileSync(path.join(root, 'target', 'build.txt'), 'generated\n');
      fs.mkdirSync(path.join(root, '.agentsam', 'machine'), { recursive: true });
      fs.writeFileSync(path.join(root, '.agentsam', 'machine', 'state.sqlite'), '');

      const inventory = buildInventory({ root });
      assert.deepEqual(inventory.cargo_workspace_roots, ['core', 'worker']);
      assert.ok(inventory.categories.source.includes('core'));
      assert.ok(inventory.categories.source.includes('worker'));
      assert.ok(inventory.categories.docs.includes('docs'));
      assert.ok(inventory.categories.dependencies.includes('target'));
      assert.ok(inventory.categories.operational.includes('.agentsam'));

      assert.ok(inventory.suggested.include.includes('core'));
      assert.ok(inventory.suggested.include.includes('worker'));
      assert.ok(inventory.suggested.include.includes('docs'));
      assert.ok(inventory.suggested.exclude.includes('target'));
      assert.ok(inventory.suggested.exclude.includes('.agentsam'));
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
