import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createRequire } from 'node:module';
const { JSDOM } = createRequire(new URL('../package.json', import.meta.url))('jsdom');
import { themeStoreTrySelection } from '../frontend/src/lib/apps/theme-store-selection.ts';
const root = resolve(import.meta.dirname,'..');
const read = path => readFileSync(resolve(root,path),'utf8');

test('selection travels directly through the canonical Store and authenticated CMS handoff',()=>{
  const store=read('frontend/src/routes/(apps)/admin/store.tsx');
  assert.match(store,/themeStoreTrySelection\(search\)/);
  assert.match(store,/ThemeStoreInstallEntry selection=\{selected\}/);
  const host=read('frontend/src/routes/(apps)/admin/apps/ecommerce-cms-agentsam.tsx');
  for(const name of ['theme_sku','theme_version','action'])
    assert.match(host,new RegExp("resolved\\.searchParams\\.set\\('"+name+"'"),'iframe dropped '+name);
});
test('Try theme opens its account-owned Theme Studio workspace, not a synthetic draft site',()=>{
  const browser=read('../ecommerce-cms-agentsam/frontend/static/js/website-theme-browser.js');
  const store=read('../ecommerce-cms-agentsam/frontend/static/js/store.js');
  assert.match(browser,/if \(installIntent && selectedSlug\)/);
  assert.match(browser,/showInstallStage\(\)/);
  assert.match(browser,/trustedHandoff/);
  assert.match(browser,/result.scope!=='account'/);
  assert.match(browser,/editor.pathname!=='\/admin\/theme-editor'/);
  assert.match(browser,/project!==result.project_id/);
  assert.match(browser,/window.__agentsamAdminNavigate\(route\)/);
  assert.match(browser,/window.location.assign\(route\)/);
  assert.match(store,/id="browse-themes-shortcut">Visit Theme Store/);
});
test('installing is not a publish or active theme replacement',()=>{
  const install=read('backend/worker/studio-website-theme-install.js');
  const storage=read('../ecommerce-cms-agentsam/backend/cms/theme-project-store.mjs');
  assert.match(install,/installThemeDraft\(env,accountId,slug,installPayload\)/);
  assert.match(install,/scope:siteId\?'site':'account'/);
  assert.match(install,/requireCmsSiteAccess/);
  assert.match(storage,/if\(!siteId\) \{[\s\S]*?createThemeProject\(env,accountId,copy\)/);
  assert.doesNotMatch(install,/publishTheme|activateTheme/);
});

test('real Theme Store selection is accepted, malformed or forged handoffs are ignored',()=>{
  assert.deepEqual(themeStoreTrySelection({
    action:'try',theme_sku:'iam.theme.plain-jane',theme_version:'0.1.0',
  }),{theme_sku:'iam.theme.plain-jane',theme_version:'0.1.0',action:'try'});
  assert.deepEqual(themeStoreTrySelection({
    action:'try',theme_sku:'iam.theme.revise',theme_version:'2.6.13',
  }),{theme_sku:'iam.theme.revise',theme_version:'2.6.13',action:'try'});
  for(const value of [
    {action:'try',theme_sku:'iam.theme..',theme_version:'2.6.13'},
    {action:'try',theme_sku:'iamXtheme.revise',theme_version:'2.6.13'},
    {action:'try',theme_sku:'iam.theme.revise',theme_version:'2.6.13malicious'},
    {action:'try',theme_sku:'iam.theme.revise',theme_version:'../2'},
    {action:'publish',theme_sku:'iam.theme.revise',theme_version:'2.6.13'},
    {action:'try',theme_sku:'iam.theme.revise',theme_version:''},
  ])assert.equal(themeStoreTrySelection(value),null);
});

test('Try Theme posts a site-free install body regardless of browsing context',()=>{
  const browser=read('../ecommerce-cms-agentsam/frontend/static/js/website-theme-browser.js');
  assert.ok(browser.includes('body:JSON.stringify({version:theme.version})'));
  assert.ok(!browser.includes('site_id:preferredSiteId'));
  assert.ok(!browser.includes('preferredSiteId()'));
});

for (const [label, receipt, expected] of [
  ['account draft', {scope:'account',project_id:'theme_test',editor_url:'/admin/theme-editor?project=theme_test&page=home'}, '/admin/theme-editor?project=theme_test&page=home'],
  ['wrong project', {scope:'account',project_id:'theme_test',editor_url:'/admin/theme-editor?project=theme_other&page=home'}, null],
  ['site scope', {scope:'site',site_id:'site_live',project_id:'theme_test',editor_url:'/admin/theme-editor?project=theme_test&page=home'}, null],
  ['foreign origin', {scope:'account',project_id:'theme_test',editor_url:'https://other.example/admin/theme-editor?project=theme_test&page=home'}, null],
  ['site query', {scope:'account',project_id:'theme_test',editor_url:'/admin/theme-editor?project=theme_test&page=home&site_id=site_live'}, null],
]) test(`actual Theme Store Try handles ${label} safely`, async () => {
  const dom = new JSDOM('<div id="theme-marketplace-grid"></div>', {
    url:'https://studio.example/admin/store?action=try&theme_sku=iam.theme.test&theme_version=1.0.0&site_id=site_live',
    referrer:'https://themes.inneranimalmedia.com/', runScripts:'outside-only',
  });
  const calls=[], destinations=[];
  const {window}=dom;
  window.__AGENTSAM_WEBSITE_THEMES_ENDPOINT='/api/catalog-fixture';
  window.__agentsamAdminNavigate=route=>{destinations.push(route);return true;};
  window.fetch=async (url, options)=>{
    calls.push({url, options});
    return {ok:true,json:async()=>url==='/api/catalog-fixture'
      ? {ok:true, products:[{slug:'test',name:'Test theme',version:'1.0.0',can_install:true}]}
      : {ok:true,...receipt}};
  };
  try {
    window.eval(read('../ecommerce-cms-agentsam/frontend/static/js/website-theme-browser.js'));
    for(let n=0;n<20 && !destinations.length && !window.document.querySelector('[role=alert]');n++) await new Promise(r=>setTimeout(r,5));
    assert.equal(calls.length,2);
    assert.deepEqual(JSON.parse(calls[1].options.body),{version:'1.0.0'});
    assert.deepEqual(destinations,expected?[expected]:[]);
    assert.equal(Boolean(window.document.querySelector('[role=alert]')), !expected);
  } finally { window.close(); }
});
