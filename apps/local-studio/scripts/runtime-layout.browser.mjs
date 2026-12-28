// Real React runtime manager + portable Settings panel, compiled with the app's
// Tailwind theme. Only transport responses and the surrounding stage are fixtures.
// Run on a machine with Chrome: node scripts/runtime-layout.browser.mjs
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';
import { compile } from '@tailwindcss/node';
import { Scanner } from '@tailwindcss/oxide';
import { chromium } from 'playwright';

const app = fileURLToPath(new URL('../', import.meta.url));
const runtime = resolve(app, 'frontend/src/components/runtime');
const machines = resolve(app, '../../packages/agentsam-settings/src/frontend/machines.tsx');
const style = resolve(app, 'frontend/src/styles.css');
const entry = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { RuntimeManagerPage } from './frontend/src/components/runtime/RuntimeManagerPage';
createRoot(document.getElementById('root')).render(<RuntimeManagerPage embedded returnTo="/admin/build?view=machines"/>);
`;
const js = buildSync({
  stdin: { contents: entry, loader: 'tsx', resolveDir: app, sourcefile: 'runtime-layout.tsx' },
  absWorkingDir: app, tsconfig: resolve(app, 'frontend/tsconfig.json'),
  bundle: true, write: false, jsx: 'automatic', format: 'iife', platform: 'browser',
  alias: { react: resolve(app,'node_modules/react'), 'react-dom': resolve(app,'node_modules/react-dom') },
  loader: { '.css': 'empty', '.svg': 'dataurl' },
  define: { 'import.meta.env':'{}', 'import.meta.env.DEV':'false', 'import.meta.env.PROD':'true', 'process.env.NODE_ENV':'"production"' },
}).outputFiles[0].text;
assert.match(js, /Device controls/, 'bundled portable Settings machine source');
const compiled = await compile(readFileSync(style, 'utf8'), { base: dirname(style), onDependency(){} });
const files = [
  ...readdirSync(runtime).filter(name => name.endsWith('.tsx')).map(name => resolve(runtime, name)),
  machines, resolve(app, 'frontend/src/components/ui/button.tsx'), resolve(app, 'frontend/src/components/ui/dialog.tsx'),
];
const candidates = new Scanner({ sources: [] }).scanFiles(files.map(file => ({ content: readFileSync(file, 'utf8'), extension:'tsx' })));
const css = compiled.build(candidates);
assert.match(css, /minmax\(0,\s*1fr\)/, 'app utility CSS contains constrained grid tracks');

const date = '2026-12-22T00:00:00Z';
const now = Math.floor(Date.now()/1000);
const digest = 'registry.example.test/' + 'abcd'.repeat(20) + '/agentsam-worker@sha256:' + 'a'.repeat(64);
const longApplication = 'runtime-app-' + 'x'.repeat(90);
const machine = {
  instanceId: 'tinst_fixture', connectionId: 'conn_fixture', name: 'Fixture workstation', hostname:'test-machine.example', platform:'darwin', arch:'arm64',
  provider:'agentsam', substrate:'host', status:'ready', lastSeenAt:now, runtimeAdapter:'agentsamd', runtimeName:'AgentSam',
  transport:'direct_https', endpointUrl:'https://fixture-device.test', executionLane:'local', isDefault:true, isActive:true,
  priority:1, health:'healthy', healthCheckedAt:now, activeCredentials:1, credentialLastUsed:now, tunnel:null, capabilities:{},
};
const evidence = {
  observed_at: date, providers: {
    cloudflare: {
      grant:{state:'grant_recorded',accounts:[{cloudflare_account_id:'fixture',label:'Fixture account',containers_scope:true}]},
      discovery:{state:'verified',verified_at:date},
      resources:[{instance_id:'inst_fixture',name:longApplication,provider:'cloudflare',substrate:'container',provider_product:'cloudflare_container',status:'ready',classification:'agentsam_go_worker',registered:true,image:digest,instances:{active:1,assigned:0,declared:1},attachable:false,exec_available:false}],
      capabilities:{exec:false,pty:false,reason:'No sandbox binding'},create:{available:false,reason:'sandbox_worker_not_deployed'},
    },
    google_cloud:{grant:{state:'not_connected',connections:[]},discovery:{state:'not_run'},resources:[],create:{available:false},capabilities:{exec:false,pty:false}},
    local_containers:{docker:{state:'not_verified',containers:[]},apple_container:{state:'not_verified',containers:[]},capabilities:{exec:false,pty:false}},
  },
};
const counts = { requests:156,errors:9,storage_operations:187,wall_time_us:3600000000,billable_duration_gb_s:123,active_time_us:143,cpu_time_us:4800 };
const metric = {...counts,namespace_id:'ns-fixture',script:'fixture-script',response_body_bytes:123,by_type:{fetch:12},by_status:{ok:147,error:9},instances:[{name:'instance-'+ 'z'.repeat(100),requests:4,errors:0,wall_time_us:5}],rows_read:12,rows_written:9,storage_deletes:0,subrequests:8,exceeded_cpu_errors:0,exceeded_memory_errors:0,fatal_internal_errors:0,memory_p50_bytes:12,memory_p95_bytes:14,memory_max_bytes:15,stored_bytes:32};
const runtimeData = {
  ok:true,range:'24h',since:date,checked_at:now,account:{id:'fixture',label:'Fixture account'},
  connection:{state:'connected'},sections:{
    containers:{state:'ready',section:'containers',truncated:false,applications:[{id:'app-fixture',name:longApplication,image:digest,version:1,updated_at:date,max_instances:5,sandbox:false,vcpu:1,memory:'512 MiB',disk:'2 GB',logs_enabled:true,ssh_enabled:false,instances:[{id:'instance-fixture',name:'Instance '+ 'q'.repeat(110),state:'running',state_updated_at:date,location:'IAD'}],instances_repair:null}]},
    usage:{state:'ready',section:'usage',usage:{instances:1,vcpus:1,memory_mib:512,disk_mb:2000},maximum:null,utilization:null},
    durable_objects:{state:'ready',section:'durable_objects',namespaces:[{id:'ns-fixture',name:'Fixture namespace',class_name:'FixtureDO',script:'fixture-script',sqlite:true,objects:[{id:'e'.repeat(64),has_stored_data:true}],objects_repair:null}]},
    metrics:{state:'ready',section:'metrics',totals:counts,namespaces:[metric]},
    deployments:{state:'ready',section:'deployments',scripts:[{script:'fixture-script',repair:null,deployments:[{id:'deployment-fixture',versions:[{version_id:'version-fixture',percentage:100}],created_on:date,source:'upload',message:'Deployment fixture'}]}]},
    observability:{state:'repair',section:'observability',repair:{kind:'retry',title:'Observability unavailable',description:'Provider read failed',action_label:'Try again',capabilities:[]}},
  },
};

const browser = await chromium.launch({channel:'chrome',headless:true});
const origin = 'http://runtime.fixture.test';
const output = process.env.RUNTIME_LAYOUT_SCREENSHOTS;
if (output) mkdirSync(output,{recursive:true});
try {
  for (const viewport of [
    {width:2560,height:1440},{width:1920,height:1080},{width:1600,height:900},{width:390,height:844},
  ]) {
    const page = await browser.newPage({ viewport, reducedMotion:'reduce' });
    const errors=[]; const calls=[]; const unknown=[];
    page.setDefaultTimeout(8000);
    page.on('pageerror',error=>{errors.push(error.message); console.error('pageerror:',error.message)});
    let cloudFailure=false;
    const screenshot = async name => output && page.screenshot({path:resolve(output,`runtime-${viewport.width}-${name}.png`),animations:'disabled'});
    await page.route('**/*',async route=>{
      const request=route.request();const url=new URL(request.url());
      if (url.origin!==origin) return route.abort();
      if (url.pathname==='/admin/build') return route.fulfill({contentType:'text/html',body:`<!doctype html><html class="dark"><head><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/app.css"></head><body><main id="fixture-stage" style="box-sizing:border-box;padding:12px;max-width:1500px;width:calc(100% - ${viewport.width>600?440:0}px);margin-inline-start:${viewport.width>600?440:0}px"><div id="root"></div></main><script src="/app.js"></script></body></html>`});
      if (url.pathname==='/app.css') return route.fulfill({contentType:'text/css',body:css});
      if (url.pathname==='/app.js') return route.fulfill({contentType:'text/javascript',body:js});
      if (url.pathname.startsWith('/api/')) calls.push({path:url.pathname+url.search,method:request.method(),body:request.postDataJSON()});
      if (url.pathname==='/api/machines') return route.fulfill({json:{ok:true,accountId:'fixture',machines:[machine]}});
      if (url.pathname==='/api/connections') return route.fulfill({json:{ok:true,machines:{items:[]}}});
      if (url.pathname==='/api/machines/providers/evidence') return route.fulfill({json:{ok:true,evidence}});
      if (url.pathname==='/api/runtime/cloudflare') return route.fulfill({status:cloudFailure?401:200,json:cloudFailure?{ok:false}:runtimeData});
      if (url.pathname==='/api/machines/action') return route.fulfill({json:{ok:true}});
      if (url.pathname==='/api/analytics/runtime-probes') return route.fulfill({json:{ok:true,events:[],basin:{status:'unavailable'}}});
      if (url.pathname==='/favicon.ico') return route.fulfill({status:404,body:''});
      unknown.push(url.pathname);return route.fulfill({status:404,json:{ok:false}});
    });
    const contained=async label=>{
      const layout=await page.evaluate(()=>{
        const root=document.documentElement;const stage=document.getElementById('fixture-stage');
        return {viewport:innerWidth,document:root.scrollWidth,stageWidth:stage.clientWidth,stageScroll:stage.scrollWidth};
      });
      assert.equal(layout.viewport,viewport.width);
      assert.ok(layout.document<=layout.viewport+1,`${label}: document overflow ${JSON.stringify(layout)}`);
      assert.ok(layout.stageScroll<=layout.stageWidth+1,`${label}: stage overflow ${JSON.stringify(layout)}`);
    };
    await page.goto(origin+'/admin/build?view=machines');
    const device=page.getByRole('article',{name:'Fixture workstation'});
    try { await device.waitFor(); } catch(error) { console.error('fixture content', await page.locator('body').innerText().catch(()=>''), 'calls', calls, 'unknown', unknown); throw error; } await contained('device inventory');await screenshot('devices');
    assert.ok(!calls.some(c=>c.path.startsWith('/api/runtime/cloudflare')), 'Cloudflare is lazy until its view opens');
    const controls=device.locator('summary').filter({hasText:'Device controls'});
    await controls.click();
    await device.getByRole('button',{name:'Quit music',exact:true}).click();
    await device.getByText('Quit music: done').waitFor();
    assert.deepEqual(calls.find(c=>c.path==='/api/machines/action'),{path:'/api/machines/action',method:'POST',body:{connection_id:'conn_fixture',action:'quit_media'}});
    await device.getByRole('button',{name:/Settings Details for/}).click();
    await device.getByText('tinst_fixture',{exact:true}).waitFor();await contained('expanded device');

    const runtimeNav=page.getByRole('navigation',{name:'Machine and runtime views'});
    await runtimeNav.getByRole('button',{name:'Execution providers'}).click();
    const provider=page.getByRole('region',{name:'Cloudflare container applications',exact:true});
    await provider.getByRole('button',{name:'Details',exact:true}).click();
    await provider.getByText(digest,{exact:true}).waitFor();
    await contained('provider evidence');await screenshot('providers');
    await runtimeNav.getByRole('button',{name:'Cloudflare',exact:true}).click();
    const cloud=page.locator('#cloudflare-runtime');const sections=cloud.getByRole('navigation',{name:'Cloudflare resources'});
    await cloud.getByRole('button',{name:new RegExp(longApplication)}).click();
    await cloud.getByText(digest,{exact:true}).waitFor();await contained('container detail');await screenshot('containers');
    await cloud.getByRole('textbox',{name:'Search Cloudflare runtime'}).fill('does-not-match');
    await cloud.getByText('No resources match this filter.').waitFor();await contained('filter empty state');
    await sections.getByRole('button',{name:'Metrics',exact:true}).click();
    await cloud.getByRole('button',{name:/FixtureDO/}).click();
    await contained('durable metrics');await screenshot('metrics');
    await sections.getByRole('button',{name:'Deployments',exact:true}).click();
    await cloud.getByText('Deployment fixture',{exact:false}).waitFor();
    await sections.getByRole('button',{name:'Observability',exact:true}).click();
    await cloud.getByText('Provider read failed').waitFor();
    cloudFailure=true;await cloud.getByRole('button',{name:'7 days',exact:true}).click();
    await cloud.getByText(/Sign in again to see your Cloudflare runtime/).waitFor();
    assert.ok(calls.some(c=>c.path==='/api/runtime/cloudflare?range=7d'));
    cloudFailure=false;await cloud.getByRole('button',{name:'Try again',exact:true}).click();
    await sections.getByRole('button',{name:'Containers',exact:true}).click();await contained('retry');
    assert.deepEqual(errors,[]);assert.deepEqual(unknown,[]);
    console.log(`PASS ${viewport.width}×${viewport.height}: real component/client, device controls, provider evidence, long images and metrics, resource filter, partial denial, session failure and retry; no stage/document overflow`);
    await page.close();
  }
} finally { await browser.close(); }
