import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const repo = fileURLToPath(new URL('../../', import.meta.url));
test('session end checkpoint is opt-in, private, bounded and never publishes', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'agentsam-local-merkle-'));
  t.after(() => fs.rm(root,{recursive:true,force:true}));
  const hooks = path.join(root,'.agentsam/hooks');
  await fs.mkdir(hooks,{recursive:true});
  const script = path.join(hooks,'merkle-local-checkpoint.mjs');
  await fs.copyFile(path.join(repo,'.agentsam/hooks/merkle-local-checkpoint.mjs'),script);
  await fs.symlink(path.join(repo,'packages'),path.join(root,'packages'));
  await fs.writeFile(path.join(root,'source.txt'),'fixture');
  const run = () => JSON.parse(execFileSync(process.execPath,[script], { input: '{"hook":"session_end"}',encoding:'utf8' })).metadata;
  assert.equal(run().merkle_checkpoint,'not_enabled');
  const dir=path.join(root,'.agentsam/merkle');
  await fs.mkdir(dir,{recursive:true});
  const config = path.join(dir,'autonomous.json');
  await fs.writeFile(config, JSON.stringify({schema:'agentsam.merkle.autonomous.v1',enabled:true,account_id:'acct_a',max_checkpoints:1}),{mode:0o600});
  const captured=run();
  assert.equal(captured.persistence,'local_only');
  assert.equal(captured.merkle_checkpoint,'captured');
  assert.equal(captured.full_ci_verified,false);
  const manifest=path.join(dir,'checkpoints',captured.account_namespace,captured.manifest_name);
  assert.equal(JSON.parse(await fs.readFile(manifest,'utf8')).rootHash,captured.root_hash);
  assert.equal((await fs.stat(manifest)).mode & 0o077,0);
  assert.equal(run().merkle_checkpoint,'capacity_reached');
});

test('CLI snapshot with connection or lease provenance does not attempt remote publication', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'agentsam-merkle-cli-'));
  t.after(() => fs.rm(root,{recursive:true,force:true}));
  await fs.writeFile(path.join(root,'source.txt'),'fixture');
  const cli = new URL('../../src/commands/merkle.js',import.meta.url).href;
  for (const option of ['--connection-id','--runtime-lease-id']) {
    const code = `import { runMerkle } from ${JSON.stringify(cli)}; await runMerkle(['snapshot',${JSON.stringify(root)},'--force',${JSON.stringify(option)},'fixture','--json']);`;
    const result = JSON.parse(execFileSync(process.execPath,['--input-type=module','-e',code],{encoding:'utf8',env:{...process.env,AGENTSAM_WRANGLER_CONFIG:'/must-not-read'}}));
    assert.equal(result.persisted,null);
    assert.match(result.rootHash,/^sha256:/);
  }
});
