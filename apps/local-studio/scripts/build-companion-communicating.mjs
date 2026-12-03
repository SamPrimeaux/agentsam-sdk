// Deterministic derivative of existing companion artwork, with a shared paper-plane
// motif. No third-party character art or network access is required.
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
const require = createRequire(import.meta.url);
const sharp = require('sharp');
const root = resolve('assets/brand/inneranimal-companions/v1');
const catalog = JSON.parse(readFileSync(join(root,'catalog.json'),'utf8'));
const ids = catalog.companions.filter(c=>c.assetStatus==='runtime-ready').map(c=>c.id);
for (const id of ids) {
  const dir=join(root,id), manifestPath=join(dir,'companion.json');
  const manifest=JSON.parse(readFileSync(manifestPath,'utf8'));
  const source=join(dir,manifest.states.working.src);
  const tmp=mkdtempSync(join(tmpdir(),'agent-communicating-'));
  try {
    // Retain the actual working frames, rescale to leave space for the flight path.
    execFileSync('ffmpeg',['-v','error','-y','-i',source,'-fps_mode','passthrough',join(tmp,'source-%03d.png')]);
    const {readdirSync}=await import('node:fs');
    const frames=readdirSync(tmp).filter(f=>f.startsWith('source-')).sort();
    if(!frames.length)throw new Error('No working frames: '+id);
    for(let i=0;i<12;i++){
      const phase=i/12, x=Math.round(65+166*phase), y=Math.round(105-78*Math.sin(Math.PI*phase));
      const alpha=Math.min(1,(i+1)/2,(12-i)/2);
      const plane=Buffer.from('<svg width="256" height="256" xmlns="http://www.w3.org/2000/svg"><g opacity="'+alpha+'" transform="translate('+x+' '+y+') rotate(-15)"><path d="M-18 4 L16 -8 L5 15 L-1 6 L-7 12 L-6 4 Z" fill="#f4f6ff" stroke="#52677e" stroke-width="1.4" stroke-linejoin="round"/><path d="M-6 4 L16 -8 L-1 6" fill="none" stroke="#8ca3b9" stroke-width="1.2"/></g></svg>');
      const pet=await sharp(join(tmp,frames[Math.floor(i*frames.length/12)])).resize(224,224,{fit:'contain',background:{r:0,g:0,b:0,alpha:0}}).png().toBuffer();
      await sharp({create:{width:256,height:256,channels:4,background:{r:0,g:0,b:0,alpha:0}}}).composite([{input:pet,left:16,top:28},{input:plane}]).png().toFile(join(tmp,'frame-'+String(i).padStart(3,'0')+'.png'));
    }
    const src='animations/'+id+'-communicating.png';
    execFileSync('ffmpeg',['-v','error','-y','-framerate','8','-i',join(tmp,'frame-%03d.png'),'-pix_fmt','rgba','-plays','0','-f','apng',join(dir,src)]);
    manifest.states.communicating={src,fps:8,loop:true,frames:12};
    if(Number.isInteger(manifest.runtimeStateCount))manifest.runtimeStateCount=Object.keys(manifest.states).length;
    writeFileSync(manifestPath,JSON.stringify(manifest,null,2)+'\n');
    console.log(id+': 12 communicating frames');
  } finally {rmSync(tmp,{recursive:true,force:true});}
}
