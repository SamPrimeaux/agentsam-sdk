// CSS regression harness: exercise real terminal/code pane styles in desktop Chrome.
// It does not require the authenticated app, package rebuild, or a running PTY.
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const { chromium } = createRequire(import.meta.url)('playwright');
const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const terminal = read('../frontend/src/components/workbench/terminal-pane.css');
const code = read('../frontend/src/components/workbench/code-workspace.css');
const fixture = '<style>*{box-sizing:border-box} body{margin:0;font:13px sans-serif} button{font:inherit} .studio-terminal-tab{display:flex;align-items:center;height:28px;min-width:0;padding-right:4px} .studio-terminal-tab-select{display:flex;align-items:center;min-width:0;padding:0 8px} .truncate{white-space:nowrap;overflow:hidden;text-overflow:ellipsis} .studio-terminal-toolbar-actions button{width:28px;height:28px;flex:0 0 28px}</style>';
const tabs = Array.from({length:12}, (_,i) => '<div class="studio-terminal-tab"><button class="studio-terminal-tab-select"><span class="studio-terminal-tab-label truncate">Terminal '+(i+1)+' · a very long workspace label</span></button><button class="studio-terminal-tab-close">×</button></div>').join('');
const controls = n => Array.from({length:n}, (_,i) => '<button aria-label="Control '+i+'">+</button>').join('');
const browser = await chromium.launch({headless:true,channel:'chrome'});
try {
  const page = await browser.newPage({viewport:{width:1400,height:900}});
  await page.setContent(fixture+'<style>'+terminal+'\n'+code+'</style><div id="host"><div class="studio-terminal-pane"><div class="studio-terminal-toolbar"><div class="studio-terminal-session-strip">'+tabs+'</div><div class="studio-terminal-toolbar-actions">'+controls(3)+'<div class="studio-terminal-layout-actions">'+controls(5)+'</div></div></div></div><div class="code-workspace" style="height:600px"><div class="code-workspace__start"><div class="code-workspace__hero"><h1>What should we build?</h1></div><div class="code-workspace__start-composer"><div class="code-workspace__context-row"><strong>Workspace</strong><button class="code-workspace__context-chip">Long workspace name</button><button class="code-workspace__context-chip">This computer</button><button class="code-workspace__branch">development branch</button></div></div></div></div></div>');
  for (const width of [1200,780,600,560,400,320,210]) {
    await page.locator('#host').evaluate((el,w)=>{el.style.width=w+'px'},width);
    const geometry = await page.evaluate(()=>{
      const el=s=>document.querySelector(s);
      const r=s=>el(s).getBoundingClientRect();
      const rect=s=>({top:r(s).top,right:r(s).right,bottom:r(s).bottom,height:r(s).height,left:r(s).left});
      const scroll=s=>({width:el(s).clientWidth,content:el(s).scrollWidth,position:el(s).scrollLeft});
      return {
        pane:rect('.studio-terminal-pane'), toolbar:rect('.studio-terminal-toolbar'),
        strip:rect('.studio-terminal-session-strip'), actions:rect('.studio-terminal-toolbar-actions'),
        tops:[...document.querySelectorAll('.studio-terminal-tab')].map(e=>e.getBoundingClientRect().top),
        stripScroll:scroll('.studio-terminal-session-strip'), actionScroll:scroll('.studio-terminal-toolbar-actions'),
        workspace:rect('.code-workspace'), context:rect('.code-workspace__context-row'),
        padding:getComputedStyle(el('.code-workspace__start')).paddingLeft,
        wrap:getComputedStyle(el('.code-workspace__context-row')).flexWrap,
        documentWidth:document.documentElement.scrollWidth
      }
    });
    assert.equal(new Set(geometry.tops).size,1, width+' all terminal tabs stay in one row');
    assert.ok(geometry.toolbar.height<=76,width+' bounded terminal toolbar');
    assert.ok(geometry.stripScroll.content>geometry.stripScroll.width,width+' sessions can scroll');
    assert.ok(geometry.strip.right<=geometry.pane.right&&geometry.actions.right<=geometry.pane.right,width+' toolbar remains within pane');
    if(width>560) assert.equal(geometry.strip.top,geometry.actions.top,width+' one row');
    else assert.ok(geometry.actions.top>=geometry.strip.bottom,width+' controls second row');
    assert.equal(geometry.padding,width<=640?'10px':width<=900?'16px':'28px',width+' code padding follows container');
    assert.equal(geometry.wrap,width<=640?'nowrap':'wrap',width+' code context wrapping follows container');
    assert.ok(geometry.context.right<=geometry.workspace.right,width+' code context fits pane');
    assert.equal(geometry.documentWidth,1400,width+' no document overflow');
    if (width===210) {
      assert.ok(geometry.actionScroll.content>geometry.actionScroll.width,'extra-narrow controls scroll rather than disappear');
      const end = await page.locator('.studio-terminal-toolbar-actions').evaluate(e=>{e.scrollLeft=e.scrollWidth; return e.scrollLeft});
      assert.ok(end>0,'control row scrolls to its end');
      await page.locator('.studio-terminal-toolbar-actions').evaluate(e=>{e.scrollLeft=0});
    }
    console.log('PASS '+width+'px: terminal toolbar '+geometry.toolbar.height+'px; code context '+geometry.wrap+', '+geometry.padding+' padding');
  }
  await page.close();
} finally {
  await browser.close();
}
