// Build the private ABI only on a trusted deployment host, never into Git/npm.
import { mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const output = fileURLToPath(new URL('../backend/generated/asrust-vault-codec.mjs',import.meta.url));
await mkdir(resolve(output,'..'),{recursive:true});
// Ordinary build/test entrypoints ensure the file exists without replacing an
// explicitly staged private codec. cf:build always stages the requested mode.
if (process.argv.includes('--if-missing') && existsSync(output)) process.exit(0);
const checkout = process.env.ASRUST_CHECKOUT;
if (!checkout) {
  await writeFile(output,'export default null;\n');
  console.log('[ASRust Vault] legacy-compatible build; private codec not configured');
} else {
  const root=resolve(checkout);
  const rev=execFileSync('git',['-C',root,'rev-parse','HEAD'],{encoding:'utf8'}).trim();
  const status=execFileSync('git',['-C',root,'status','--porcelain'],{encoding:'utf8'}).trim();
  if(status) throw Error('Private ASRust checkout must be clean');
  const schemas=resolve(root,'packages/asrust-proto-ts/dist/gen/agentsam/asrust/kms/v1/kms_pb.js');
  const protobuf=resolve(root,'packages/asrust-proto-ts/node_modules/@bufbuild/protobuf/dist/esm/index.js');
  if(!existsSync(schemas)||!existsSync(protobuf)) throw Error('Build the private ASRust protobuf package first');
  const {build}=await import('esbuild');
  await build({stdin:{contents:'import * as protobuf from '+JSON.stringify(protobuf)+'; import * as schemas from '+JSON.stringify(schemas)+'; export default {protobuf,schemas};',resolveDir:root},outfile:output,bundle:true,format:'esm',platform:'browser',target:'es2022',logLevel:'silent'});
  console.log('[ASRust Vault] private codec staged from '+rev);
}
