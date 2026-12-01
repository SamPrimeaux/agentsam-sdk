// Exercise the actual shell styles in both host geometries, without authentication.
// This is a CSS regression harness, not a full application acceptance test.
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const { chromium } = createRequire(import.meta.url)('playwright');
const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const nav = read('../../../packages/agentsam-nav/src/shell.css');
const standalone = [nav,read('../frontend/agentsam/shell.css'),read('../frontend/agentsam/platform-console.css')].join('\n');
const hosted = [read('../../ecommerce-cms-agentsam/frontend/static/css/console.css'),nav,read('../frontend/agentsam/shared-nav-host.css')].join('\n');
const drawer = '<div class="as-nav-mobile-push-shell" data-open="false"><aside class="as-nav-mobile-drawer" data-open="false">Navigation</aside></div>';
const browser = await chromium.launch({headless:true,channel:'chrome'});
try {
 for (const width of [390,820]) for (const host of ['standalone','hosted']) {
  const page=await browser.newPage({viewport:{width,height:844}});
  const isHosted=host==='hosted';
  const main=isHosted?'.console-workspace':'.agentsam-main';
  const content=isHosted?`<body class="console-theme agentsam-shared-navigation"><div id="console-app"><div class="console-shell"><header class="console-topbar">Menu</header><div class="console-body"><aside class="console-sidenav admin-sidebar">${drawer}</aside><main class="console-workspace">Workspace</main></div></div></div></body>`:`<div class="as-nav-scope agentsam-shell platform-console">${drawer}<div class="agentsam-main"><div class="platform-console-topbar agentsam-nav-compact-only">Menu</div><div class="platform-console-stage"><main class="agentsam-route">Conversation</main><div class="agentsam-code-route" hidden>Parked Code</div></div></div></div>`;
  await page.setContent(`<style>html,body{margin:0} ${isHosted?hosted:standalone}</style>${content}`);
  const bounds=()=>page.evaluate(({main,isHosted})=>{const r=s=>document.querySelector(s).getBoundingClientRect();return {left:r(main).left,width:r(main).width,drawerWidth:r('.as-nav-mobile-drawer').width,drawerTop:r('.as-nav-mobile-drawer').top,drawerBottom:r('.as-nav-mobile-drawer').bottom,scrollWidth:document.documentElement.scrollWidth,headerLeft:r(isHosted?'.console-topbar':'.platform-console-topbar').left,parkedWidth:isHosted?0:r('.agentsam-code-route').width}}, {main,isHosted});
  const closed=await bounds(); assert.equal(closed.left,0); assert.ok(Math.abs(closed.width-width)<.5); assert.equal(closed.parkedWidth,0);
  const toggle=async open=>{await page.evaluate(open=>document.querySelectorAll('.as-nav-mobile-push-shell,.as-nav-mobile-drawer').forEach(e=>e.dataset.open=String(open)),open);await page.waitForFunction(({main,open,isHosted})=>{const r=s=>document.querySelector(s).getBoundingClientRect();const target=open?r('.as-nav-mobile-drawer').width:0;return Math.abs(r(main).left-target)<.5&&Math.abs(r(isHosted?'.console-topbar':'.platform-console-topbar').left-target)<.5}, {main,open,isHosted});};
  await toggle(true); const open=await bounds();assert.ok(Math.abs(open.width-width)<.5);assert.equal(open.scrollWidth,width);assert.ok(Math.abs(open.drawerTop)<1);assert.ok(Math.abs(open.drawerBottom-844)<1);
  await toggle(false);assert.ok(Math.abs((await bounds()).width-width)<.5);
  console.log(`${host} ${width}px: closed ${closed.width}px, revealed ${open.drawerWidth}px, content ${open.width}px, drawer ${open.drawerTop}–${open.drawerBottom}px`);await page.close();
 }
}finally{await browser.close()}
