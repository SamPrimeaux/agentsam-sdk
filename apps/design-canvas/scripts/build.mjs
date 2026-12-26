import { build } from 'esbuild';
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
const here=fileURLToPath(new URL('../',import.meta.url));
const root=resolve(here,'../..');
const out=resolve(here,'dist');
const localStudioModules=resolve(root,'apps/local-studio/node_modules');
const reactRuntime=existsSync(resolve(localStudioModules,'react'))?resolve(localStudioModules,'react'):resolve(root,'node_modules/react');
const reactDomRuntime=existsSync(resolve(localStudioModules,'react-dom'))?resolve(localStudioModules,'react-dom'):resolve(root,'node_modules/react-dom');
rmSync(out,{recursive:true,force:true});mkdirSync(out,{recursive:true});
execFileSync(process.execPath,[resolve(here,'scripts/generate-documents.mjs')],{stdio:'inherit'});
// Build the shared Workbench frame first so the standalone app never bundles stale JS or CSS.
execFileSync(process.execPath,[resolve(root,'packages/agentsam-workbench/scripts/build.mjs')],{cwd:root,stdio:'inherit'});
await build({
 entryPoints:[resolve(here,'src/main.tsx')],
 bundle:true,platform:'browser',format:'esm',splitting:true,target:'es2022',jsx:'automatic',
 loader:{'.svg':'dataurl'},
 define:{'import.meta.env.DEV':'false'},
 outdir:out,entryNames:'app',chunkNames:'chunks/[name]-[hash]',minify:true,logLevel:'info',
 alias:{
  '@inneranimalmedia/agentsam-workbench/creative-covers':resolve(root,'packages/agentsam-workbench/dist/widgets/creative-covers.js'),
  '@inneranimalmedia/agentsam-workbench/workflows':resolve(root,'packages/agentsam-workbench/dist/workflows/index.js'),
  '@inneranimalmedia/agentsam-workbench/workflows/workflow-studio.css':resolve(root,'packages/agentsam-workbench/dist/workflows/workflow-studio.css'),
  '@':resolve(root,'apps/local-studio/frontend/src'),
  // The standalone bundle imports shared Workbench components from the Local Studio tree.
  // Resolve every React import to the host's single runtime to avoid invalid-hook-call failures.
  'react':reactRuntime,
  'react-dom':reactDomRuntime
 }
});
cpSync(resolve(here,'index.html'),resolve(out,'index.html'));
cpSync(resolve(here,'public/sources'),resolve(out,'sources'),{recursive:true});
cpSync(resolve(here,'public/workspace-covers'),resolve(out,'workspace-covers'),{recursive:true});
for (const cover of ['brand.svg', 'workflows.svg']) {
  cpSync(resolve(root,'packages/agentsam-workbench/src/widgets/covers',cover),resolve(out,'workspace-covers',cover));
}
console.log('AgentSam Design Canvas app built:',out);
