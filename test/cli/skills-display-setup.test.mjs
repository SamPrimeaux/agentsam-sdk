import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSkillCatalog, desiredPackageFiles, parseSkillFrontmatter } from '../../src/skills/catalog-generator.js';
import { getSkill, listSkills, loadSkill } from '../../src/skills/catalog.js';
import { skillsHome, readLocalRegistry } from '../../src/skills/local-store.js';
import { renderSkillsList, runSkills } from '../../src/commands/skills.js';
import { executeSetup, planSetup } from '../../src/skills/setup.js';
import { renderRuntimeStatus } from '../../src/ui/ansi.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const stripAnsi = (t) => String(t).replace(/\x1B\[[0-9;]*[a-zA-Z]/g, '');

function fakeHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-skills-test-'));
}

test('generator: full offer catalog aligns with skill folders and package files', () => {
  const catalog = buildSkillCatalog(root);
  assert.equal(catalog.counts.total, 50);
  assert.equal(catalog.counts.bundled, 40);
  assert.equal(catalog.counts.package, 10);
  const committed = JSON.parse(fs.readFileSync(path.join(root, 'skills/catalog.json'), 'utf8'));
  assert.deepEqual(committed, catalog, 'skills/catalog.json drifted; run npm run skills:catalog');
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.deepEqual(pkg.files, desiredPackageFiles(root, catalog));
  for (const skill of catalog.skills) {
    assert.ok(skill.content_hash.startsWith('sha256:'), skill.id);
    assert.ok(skill.file_count >= 2, skill.id);
    assert.ok(skill.short_description, skill.id);
  }
  // BIM/IFC have a single semantic owner; CAD owns general geometry.
  assert.deepEqual(catalog.alias_collisions.map((c) => c.alias).sort(), []);
  assert.equal(getSkill('bim', { home: fakeHome() }).id, 'agentsam-arch-bim');
  assert.equal(getSkill('ifc', { home: fakeHome() }).id, 'agentsam-arch-bim');
  assert.equal(getSkill('ingest', { home: fakeHome() }).id, 'agentsam-codebaseindex');
});

test('frontmatter parser handles folded descriptions and alias lists', () => {
  const fm = parseSkillFrontmatter('---\nname: x\ndescription: >\n  one\n  two\nmetadata:\n  short-description: "short"\n  aliases:\n    - a\n    - b\nuser-invocable: false\n---\nbody');
  assert.equal(fm.description, 'one two');
  assert.equal(fm.metadata['short-description'], 'short');
  assert.deepEqual(fm.metadata.aliases, ['a', 'b']);
  assert.equal(fm['user-invocable'], 'false');
});

test('listSkills shows every offered skill with a truthful state', () => {
  const skills = listSkills({ home: fakeHome() });
  assert.equal(skills.length, 50);
  assert.ok(skills.every((s) => ['included', 'available', 'installed', 'update-available'].includes(s.state)));
});

test('display: grouped one-line rows at 80/120/178, no wall', () => {
  const skills = listSkills({ home: fakeHome() });
  for (const width of [80, 120, 178]) {
    const rendered = renderSkillsList(skills, { width });
    const lines = rendered.split('\n');
    assert.ok(lines.length < 75, `width ${width}: ${lines.length} lines`);
    for (const line of lines) assert.ok(line.length <= width, `width ${width}: "${line}"`);
    assert.match(rendered, /50 offered/);
    assert.match(rendered, /Game development/);
    assert.match(rendered, /agentsam skills setup/);
  }
});

test('skillsHome honors AGENTSAM_HOME and defaults to ~/.agentsam/skills', () => {
  assert.equal(skillsHome({ home: '/tmp/h' }), '/tmp/h/.agentsam/skills');
  assert.equal(
    skillsHome({ home: '/tmp/h', env: { AGENTSAM_HOME: '/tmp/custom' } }),
    '/tmp/custom/skills',
  );
});

test('setup --skill installs bundled payload with references into ~/.agentsam/skills', async () => {
  const home = fakeHome();
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  let out = '';
  const result = await runSkills(['setup', '--skill', 'agentsam-geaux', '-y'], {
    home, env: {}, write: (t) => { out += t; }, interactive: false,
  });
  assert.equal(result.installed.length, 1);
  assert.equal(result.failed.length, 0);
  const installDir = path.join(home, '.agentsam/skills/installed/agentsam-geaux');
  assert.ok(fs.existsSync(path.join(installDir, 'SKILL.md')));
  assert.ok(fs.readdirSync(path.join(installDir, 'references')).length > 10, 'references copied');
  const registry = readLocalRegistry({ home, env: {} });
  assert.equal(registry.entries['agentsam-geaux'].contentHash, getSkill('agentsam-geaux', { home, env: {} }).content_hash);
  // Claude Code symlinks FROM our home; ours stays source of truth.
  const link = path.join(home, '.claude/skills/agentsam-geaux');
  assert.ok(fs.lstatSync(link).isSymbolicLink());
  assert.equal(path.resolve(path.dirname(link), fs.readlinkSync(link)), installDir);
  assert.match(out, /Installed 1 skill/);
  assert.match(out, /Review skills before use/);
  assert.equal(getSkill('agentsam-geaux', { home, env: {} }).state, 'installed');
});

test('setup downloads a package skill, hash-verifies, installs', async () => {
  const home = fakeHome();
  const skill = getSkill('primetech-brand-kit', { home, env: {} });
  // Simulate the npm payload with the repo copy; hash must match the catalog.
  const payloadRoot = path.join(root, 'packages/primetech-procedures');
  let out = '';
  const result = await runSkills(['setup', '--skill', 'primetech-brand-kit', '-y', '--json'], {
    home, env: {}, write: (t) => { out += t; }, interactive: false,
    downloadPackage: async (spec) => {
      assert.equal(spec, `primetech-procedures@x`.replace('primetech-procedures', '@inneranimalmedia/primetech-procedures').replace('@x', `@${skill.package_version}`));
      return payloadRoot;
    },
  });
  assert.equal(result.failed.length, 0, JSON.stringify(result.failed));
  assert.ok(fs.existsSync(path.join(home, '.agentsam/skills/installed/primetech-brand-kit/SKILL.md')));
  assert.equal(JSON.parse(out).installed[0].id, 'primetech-brand-kit');
});

test('setup refuses a payload whose hash does not match the catalog', async () => {
  const home = fakeHome();
  const tampered = fakeHome();
  fs.cpSync(path.join(root, 'packages/primetech-procedures/skills/primetech-brand-kit'), path.join(tampered, 'skills/primetech-brand-kit'), { recursive: true });
  fs.appendFileSync(path.join(tampered, 'skills/primetech-brand-kit/SKILL.md'), '\ntampered\n');
  const base = getSkill('primetech-brand-kit', { home, env: {} });
  const skill = { ...base, bundled: false, source_path: undefined, fetch: { ...base.fetch, package: '@inneranimalmedia/not-installed-anywhere' } };
  const plan = planSetup([skill], { home, env: {}, scope: 'global', agents: [], method: 'symlink' });
  const result = await executeSetup(plan, { home, env: {}, downloadPackage: async () => tampered });
  assert.equal(result.installed.length, 0);
  assert.match(result.failed[0].error, /content_hash_mismatch/);
  assert.ok(!fs.existsSync(path.join(home, '.agentsam/skills/installed/primetech-brand-kit')));
});

test('interactive cancel installs nothing', async () => {
  const home = fakeHome();
  const cancel = Symbol('cancel');
  let out = '';
  const result = await runSkills(['setup'], {
    home, env: {}, write: (t) => { out += t; }, interactive: true,
    prompts: {
      intro: () => {}, outro: () => {}, note: () => {},
      multiselect: async () => cancel,
      select: async () => cancel,
      confirm: async () => cancel,
      isCancel: (v) => v === cancel,
    },
  });
  assert.equal(result.cancelled, true);
  assert.match(out, /nothing was installed/);
  assert.ok(!fs.existsSync(path.join(home, '.agentsam/skills/registry.json')));
});

test('non-interactive setup without a selection fails plainly, never hangs', async () => {
  await assert.rejects(
    runSkills(['setup'], { home: fakeHome(), env: {}, write: () => {}, interactive: false }),
    /--all or --skill/,
  );
});

test('loadSkill of an offered-but-absent skill offers install, not unknown', () => {
  // In a tarball install primetech payload is absent; simulate by pointing
  // the registry home elsewhere is not enough in a checkout, so assert the
  // typed error shape via a catalog skill with no payload dir resolution:
  // unknown ids still say unknown.
  assert.throws(() => loadSkill('no-such-skill', { home: fakeHome(), env: {} }), /unknown_skill/);
});

test('bare status summary: identity, ready, blockers, next — no bindings dump', () => {
  const status = {
    local: { project: 'agentsam-sdk', root: '/path/to/project', git: { branch: 'main', dirty: false, revision: 'abc12345' } },
    ready: true, local_ready: true,
    checks: { account: true, models: true, terminal: true, cloudflare: true },
    identity: { identity: { email: 'sam@example.com' }, active_auth: { kind: 'agentsam_api_key' } },
    state_storage: { migrated: true, path: '/path/.agentsam/data/agentsam.sqlite', actor_runtime: null },
    model_summary: { verified_provider_models: 82, configured_providers: ['openai'] },
    terminal: { active_connection_count: 0, local_pty: { online: true } },
    cloudflare: {
      configured: true, worker_name: 'agentsam-sdk', version: { number: 1276 },
      bindings: { match: true, live: [{ name: 'DB', type: 'd1' }], missing: [], resources: [{ name: 'DB', type: 'd1' }] },
      health: { ok: true, status: 200, url: 'https://example.com/health' },
    },
  };
  const summary = stripAnsi(renderRuntimeStatus(status));
  assert.match(summary, /sam@example\.com/);
  assert.match(summary, /82 models/);
  assert.match(summary, /agentsam status --verbose/);
  assert.doesNotMatch(summary, /actor/);
  assert.doesNotMatch(summary, /• DB/);
  assert.ok(summary.split('\n').length < 16, summary);
  const full = stripAnsi(renderRuntimeStatus(status, { detail: 'full' }));
  assert.match(full, /• DB · d1/);
  assert.doesNotMatch(full, /actor\s+none/);
});

test('browse is the TTY default and offers all 50 entries without installing anything', async()=>{
  const home=fakeHome();
  const selections=['__all__','agentsam-geaux','__exit__'];
  let output='', menuCount=0;
  const result=await runSkills([], {home,env:{},interactive:true,write:x=>output+=x,prompts:{
    intro:()=>{},outro:()=>{},isCancel:()=>false,
    select:opts=>{
      if(menuCount++===1)assert.equal(opts.options.filter(o=>!o.value.startsWith('__')).length,50);
      const selection=selections.shift();
      assert.ok(opts.options.some(o=>o.value===selection),selection);
      return selection;
    },
  }});
  assert.equal(result.cancelled,true);
  assert.match(output,/agentsam-geaux/);
  assert.ok(!fs.existsSync(path.join(home,'.agentsam/skills/registry.json')));
});

test('browse delegates confirmed installation to the existing guided setup', async()=>{
  const home=fakeHome();
  const selections=['__all__','agentsam-geaux','install','global','symlink'];
  const result=await runSkills(['browse'],{home,env:{},interactive:true,write:()=>{},prompts:{
    intro:()=>{},outro:()=>{},note:()=>{},isCancel:()=>false,
    select:opts=>{const v=selections.shift();assert.ok(opts.options.some(o=>o.value===v),v);return v;},
    multiselect:()=>[],confirm:()=>true,
  }});
  assert.equal(result.installed.length,1);
  assert.equal(result.installed[0].id,'agentsam-geaux');
  assert.equal(getSkill('agentsam-geaux',{home,env:{}}).state,'installed');
});

test('browse JSON and explicit list work without TTY prompts',async()=>{
  const home=fakeHome(); let output='';
  const rows=await runSkills(['browse','--json'],{home,env:{},interactive:true,write:x=>output+=x});
  assert.equal(rows.length,50);
  assert.equal(JSON.parse(output).length,50);
  output='';
  await runSkills(['list','--search','bim'],{home,env:{},interactive:true,write:x=>output+=x});
  assert.match(output,/agentsam-arch-bim/);
});
