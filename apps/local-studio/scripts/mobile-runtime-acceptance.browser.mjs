/** Real compiled application hydration, not isolated CSS. API responses are test-only fixtures. */
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {resolve,extname} from 'node:path';
import {chromium} from 'playwright';
const root=resolve(import.meta.dirname,'../.output/public');
const origin='http://127.0.0.1:4501';
const browser=await chromium.launch({channel:'chrome',headless:true});
const types={'.html':'text/html','.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.json':'application/json','.svg':'image/svg+xml','.png':'image/png'};
try {
 for(const viewport of [{width:390,height:844},{width:820,height:900}]) {
  const page=await browser.newPage({viewport,isMobile:true,hasTouch:true,deviceScaleFactor:3});
  const errors=[];page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.type()==='error'&&/maximum update depth|minified react error|TypeError|hydration/i.test(m.text()))errors.push(m.text());});
  await page.addInitScript(()=>{localStorage.setItem('agentsam-work-v1',JSON.stringify({version:5,state:{sideOpen:true,sideFocused:true,workSurface:'chat'}}));localStorage.setItem('agentsam-nav:au_smoke',JSON.stringify({open:true,width:320}));});
  await page.route('**/*',async r=>{const u=new URL(r.request().url());if(u.origin!==origin)return r.abort();if(u.pathname==='/api/auth/me')return r.fulfill({json:{ok:true,authenticated:true,user:{id:'au_smoke',display_name:'Smoke'}}});if(u.pathname==='/api/studio/themes')return r.fulfill({json:{ok:true,activeThemeId:'test-theme',themes:[{id:'test-theme',name:'Test theme',themeFamily:'dark',cssVars:{'--nav-accent':'#3563EC','--nav-canvas':'#000000','--nav-surface':'#202020','--nav-sidebar':'#000000'}}]}});if(u.pathname.startsWith('/api/'))return r.fulfill({json:{ok:true,assets:[],apps:[],projects:[],notifications:[],sites:[],themes:[],drafts:[]}});const a=u.pathname==='/admin/agentsam'?'/studio-app-shell/agentsam/index.html':u.pathname;for(const c of [a,'/ecommerce-cms-agentsam'+a]){const f=resolve(root,'.'+c);if(!f.startsWith(root+'/'))continue;try{return await r.fulfill({body:await readFile(f),contentType:types[extname(c)]})}catch{}}return r.fulfill({status:404,body:''});});
  await page.goto(origin+'/admin/agentsam');
  const shell=page.locator('.agentsam-shell');const header=page.locator('.platform-console-topbar');const mode=header.getByRole('group',{name:'Conversation mode'});
  await mode.getByRole('button',{name:'Chat',exact:true}).waitFor();await mode.getByRole('button',{name:'Work',exact:true}).waitFor();
  await page.waitForFunction(()=>document.querySelector('.agentsam-shell')?.getAttribute('data-side-stage')==='closed'&&document.querySelector('.as-nav-mobile-push-shell')!==null);
  assert.equal(await page.locator('.as-nav-sidenav-reserve:visible').count(),0);assert.equal(await page.locator('.as-nav-launch-dock:visible,.as-work-shortcuts:visible').count(),0);
  const main=page.locator('.agentsam-main');const w=async loc=>(await loc.boundingBox()).width;assert.ok(Math.abs(await w(main)-viewport.width)<.5);await page.waitForFunction(()=>Math.abs(document.querySelector('.as-nav-mode-switch').getBoundingClientRect().width-159)<.5);
  const toggle=header.getByRole('button',{name:'Open sidebar'});await toggle.click();await page.waitForFunction(()=>{const m=document.querySelector('.agentsam-main').getBoundingClientRect();return Math.abs(m.x-Math.min(innerWidth*.8,320))<1;});assert.ok(Math.abs(await w(main)-viewport.width)<.5);await header.getByRole('button',{name:'Close sidebar'}).click();await page.waitForFunction(()=>Math.abs(document.querySelector('.agentsam-main').getBoundingClientRect().x)<1);
  await mode.getByRole('button',{name:'Chat',exact:true}).click();await page.locator('[data-composer-variant="chat"]').waitFor();await mode.getByRole('button',{name:'Work',exact:true}).click();await page.locator('[data-composer-variant="work"]').waitFor();
  await page.waitForFunction(()=>getComputedStyle(document.querySelector('.agentsam-shell')).getPropertyValue('--nav-accent').trim().toLowerCase()==='#3563ec');
  assert.deepEqual(errors,[]);console.log('PASS',viewport.width,'real hydrated shell, both modes, restored preferences, drawer cycle, theme registry accent; incomplete chat list tolerated');await page.close();
 }
} finally {await browser.close();}
