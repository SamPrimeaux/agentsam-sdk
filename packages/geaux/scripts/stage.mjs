import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { syncHostManifests } from '../../../src/plugins/host-manifests.js';

const packageRoot = fileURLToPath(new URL('../', import.meta.url));
const repoRoot = path.resolve(packageRoot, '../..');
const source = path.join(repoRoot, 'skills/agentsam-geaux');
const catalog = JSON.parse(fs.readFileSync(path.join(repoRoot, 'skills/catalog.json'), 'utf8'));
const entry = catalog.skills.find(x => x.id === 'agentsam-geaux');
if (!entry || entry.entry !== 'agentsam-geaux/SKILL.md') throw new Error('missing_canonical_geaux');
const dest = path.join(packageRoot, 'skills');
const expected = new Set(['agentsam-geaux']);
const core = path.join(dest, 'agentsam-geaux');
fs.mkdirSync(core, { recursive: true });
for (const file of ['SKILL.md', 'agentsam.skill.json']) fs.copyFileSync(path.join(source,file),path.join(core,file));
for (const rel of entry.references) {
  if (!/^agentsam-geaux\/references\/[a-z0-9-]+\.md$/.test(rel)) throw new Error('unexpected_geaux_reference:'+rel);
  const input = path.join(repoRoot,'skills',rel);
  const output = path.join(dest,rel);
  fs.mkdirSync(path.dirname(output),{recursive:true});
  fs.copyFileSync(input,output);
  const content = fs.readFileSync(input,'utf8');
  const skill = /^---\nname: ([a-z0-9-]+)\n/.exec(content)?.[1];
  if (skill) {
    if (expected.has(skill)) throw new Error('duplicate_geaux_skill:'+skill);
    expected.add(skill);
    const dir = path.join(dest,skill);
    fs.mkdirSync(dir,{recursive:true});
    fs.writeFileSync(path.join(dir,'SKILL.md'),content);
  }
}
// Do not silently pack stale generated directories (including a renamed skill).
for (const dir of fs.readdirSync(dest,{withFileTypes:true})) {
  if (!dir.isDirectory() || !expected.has(dir.name)) throw new Error('unexpected_generated_skill:'+dir.name);
}
const generatedReferences=new Set(entry.references.map(p=>path.basename(p)));
for(const file of fs.readdirSync(path.join(core,'references'))) {
  if(!generatedReferences.has(file)) throw new Error('unexpected_generated_reference:'+file);
}
fs.copyFileSync(path.join(repoRoot,'LICENSE'),path.join(packageRoot,'LICENSE'));
console.log('Geaux stage:',expected.size,'plugin skills,',entry.references.length,'canonical references');
// Companion artwork: one canonical copy in assets/brand, projected into the package.
const art = path.join(repoRoot, 'assets/brand/inneranimal-companions/v1/geaux/workstation/v4');
const artOut = path.join(packageRoot, 'assets/companion');
fs.rmSync(artOut, { recursive: true, force: true });
fs.mkdirSync(artOut, { recursive: true });
const artManifest = JSON.parse(fs.readFileSync(path.join(art, 'manifest.json'), 'utf8'));
const artFiles = new Set(['manifest.json', artManifest.avatar, ...Object.values(artManifest.states).map(state => state.src)]);
for (const file of artFiles) fs.copyFileSync(path.join(art, file), path.join(artOut, file));
console.log('Geaux companion:', artFiles.size, 'files');
const hosts = syncHostManifests(packageRoot);
if (!hosts.ok) throw new Error('geaux_host_manifests_failed');
console.log('Geaux host manifests:',hosts.hosts.map(h=>h.host+':'+h.status).join(' '));
