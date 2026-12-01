import { build } from 'esbuild';
import { cpSync, mkdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
const here=fileURLToPath(new URL('../',import.meta.url));
const root=resolve(here,'../..');
const fe=resolve(here,'frontend');
const out=resolve(fe,'dist');
rmSync(out,{recursive:true,force:true});mkdirSync(out,{recursive:true});
execFileSync(process.execPath,[resolve(here,'scripts/generate-brand.mjs')],{stdio:'inherit'});
execFileSync(process.execPath,[resolve(here,'scripts/generate-documents.mjs')],{stdio:'inherit'});
// Build the shared Workbench frame first so the standalone app never bundles stale JS or CSS.
execFileSync(process.execPath,[resolve(root,'packages/agentsam-workbench/scripts/build.mjs')],{cwd:root,stdio:'inherit'});
await build({
 entryPoints:[resolve(fe,'src/main.tsx')],
 bundle:true,platform:'browser',format:'iife',target:'es2022',jsx:'automatic',
 loader:{'.svg':'dataurl'},
 outdir:out,entryNames:'app',minify:true,logLevel:'info',
 alias:{
  '@':resolve(root,'apps/local-studio/frontend/src'),
  // The standalone bundle imports shared Workbench components from the Local Studio tree.
  // Resolve every React import to the host's single runtime to avoid invalid-hook-call failures.
  'react':resolve(root,'apps/local-studio/node_modules/react'),
  'react-dom':resolve(root,'apps/local-studio/node_modules/react-dom')
 }
});
cpSync(resolve(fe,'index.html'),resolve(out,'index.html'));
// Everything under frontend/public (sources, covers, brand, favicons) ships as-is.
cpSync(resolve(fe,'public'),out,{recursive:true});
console.log('PrimeTech frontend built:',out);
