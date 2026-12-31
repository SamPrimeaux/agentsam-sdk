import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { assertDistributionArchive } from '../../scripts/lib/distribution-artifact-boundary.mjs';
import { artifactPathRule, inspectArtifactBoundary, assertArtifactBoundary } from '../../scripts/lib/artifact-boundary.mjs';

test('public assets use an allowlist and distribution distinguishes source from credentials', () => {
  for (const name of ['assets/main.js','brand/logo.svg','samsketch/stl/knot.stl.gz','admin/workbench/mini-agentsam.d.ts','_headers']) {
    assert.equal(artifactPathRule(name,'public'),null,name);
  }
  for (const name of ['.env','assets/.env.production','private/secret.p8','config/credentials.json','.git/config','assets/db.sqlite','scripts/install.sh','src/native.rs','assets/main.js.map','assets/asrust-vault-codec.mjs','assets/.gitignore','rogue.zip','assets/model.gz','../secret.js']) {
    assert.notEqual(artifactPathRule(name,'public'),null,name);
  }
  for(const name of ['scripts/install.sh','src/native.rs','protocol/public.proto','.env.example']){
    assert.equal(artifactPathRule(name,'distribution'),null,name);
  }
  for(const name of ['private/auth.p12','.env.production','.agentsam/data/receipts.json','private/asrust-proto-ts/dist/index.mjs']){
    assert.notEqual(artifactPathRule(name,'distribution'),null,name);
  }
});

test('actual artifact scan detects secret contents, inline maps and links without printing bytes', (t) => {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'artifact-boundary-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const put=(name,text)=>{const file=path.join(root,name);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,text);};
  const fake='sk-'+'abcdefghijklmnopqrstuvwxyz012345';
  const fakeKey='A'.repeat(48);
  put('a.js','const value="'+fake+'";');
  put('b.json',JSON.stringify({embedded:'-----BEGIN PRIVATE KEY-----\n'+fakeKey+'\n-----END PRIVATE KEY-----'}));
  put('c.js','//# sourceMappingURL=data:application/json;base64,'+'A'.repeat(48));
  put('quoted.js','const pattern="sourceMappingURL=data:application/json";');
  put('private.js','export const CreateKeyRequestSchema = {};');
  put('asset.css','body{color:red}');
  put('entry.wasm',Buffer.from([0,97,115,109]));
  fs.symlinkSync(path.join(root,'asset.css'),path.join(root,'alias.css'));
  const r=inspectArtifactBoundary(root);
  assert.equal(r.ok,false);
  assert.deepEqual(r.findings.map(({rule})=>rule).sort(),['inline-source-map','non-regular-file','openai-like','private-key-material','private-asrust-codec'].sort());
  assert.ok(!JSON.stringify(r).includes(fake));
  assert.ok(!JSON.stringify(r).includes(fakeKey));
  assert.throws(()=>assertArtifactBoundary(root),/Artifact exposure gate failed/);
  fs.rmSync(path.join(root,'alias.css'));
  for(const name of ['a.js','b.json','c.js','private.js']) fs.rmSync(path.join(root,name));
  assert.equal(assertArtifactBoundary(root).checked,3);
});

test('built tar, crate and wheel bytes are scanned without trusting archive paths', (t) => {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'artifact-archives-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const result=spawnSync('python3',['-c',[
    'import io, pathlib, sys, tarfile, zipfile',
    'root=pathlib.Path(sys.argv[1])',
    'for name,member in [("ok.tgz","package/index.js"),("bad.crate","crate/.env"),("escape.tgz","../escape.js")]:',
    '    with tarfile.open(root/name,"w:gz") as t:',
    '        data=b"hello"; info=tarfile.TarInfo(member); info.size=len(data); t.addfile(info,io.BytesIO(data))',
    'with zipfile.ZipFile(root/"bad.whl","w") as z: z.writestr("package/private.p8","fixture")',
  ].join('\n'), root],{encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
  assert.equal(assertDistributionArchive(path.join(root,'ok.tgz')).checked,1);
  assert.throws(()=>assertDistributionArchive(path.join(root,'bad.crate')),/environment-secret-file/);
  assert.throws(()=>assertDistributionArchive(path.join(root,'bad.whl')),/sensitive-file-type/);
  assert.throws(()=>assertDistributionArchive(path.join(root,'escape.tgz')),/unsafe/);
});


test('distribution source and templates reject credential literals without emitting values', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'artifact-secret-assignment-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const fake = 'cf_fixture_' + 'X'.repeat(40);
  fs.writeFileSync(path.join(root, 'worker.js'), 'const config = { "CLOUDFLARE_API_TOKEN": "' + fake + '" };');
  fs.writeFileSync(path.join(root, '.env.example'), 'CLOUDFLARE_API_TOKEN=' + fake + '\n');
  fs.writeFileSync(path.join(root, 'runtime.js'), 'const CLOUDFLARE_API_TOKEN = process.env.CLOUDFLARE_API_TOKEN;');
  const r = inspectArtifactBoundary(root, { surface: 'distribution' });
  assert.equal(r.ok, false);
  assert.deepEqual(r.findings.map(x => x.path).sort(), ['.env.example', 'worker.js']);
  assert.ok(!JSON.stringify(r).includes(fake));
  assert.throws(() => assertArtifactBoundary(root, { surface: 'distribution' }), /assigned-secret/);
});
