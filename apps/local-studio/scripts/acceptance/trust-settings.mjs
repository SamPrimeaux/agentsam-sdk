import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright';

// A hermetic component acceptance test. No account session, network provider,
// local keychain, or Worker is accessed; all values below are synthetic.
const root=resolve(fileURLToPath(new URL('../../../..',import.meta.url)));
const css=readFileSync(resolve(root,'packages/agentsam-settings/dist/frontend/index.css'),'utf8');
const output=mkdtempSync(resolve(tmpdir(),'agentsam-trust-settings-'));
const fixture = `
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { SettingsKeysPage } from './packages/agentsam-key-manager/src/pages/SettingsKeysPage.tsx';
const now = Math.floor(Date.now()/1000);
const mk = (id,name,status='active')=>({id,name,status,kind:'account',accountId:'test-account',trackingId:id,secretPreview:'aak_test_prefix',createdBy:'test-actor',mintedBy:'test-actor',authorityType:'delegated',subjectType:'account',subjectId:'test-account',clientType:'cli',permissions:'1 permission',scopes:['repository.read'],createdAtUnix:now,expiresAtUnix:now+30*86400,created:'',expires:'',lastUsed:'Unavailable',monthlySpend:'Unavailable'});
let credentials = [mk('cred-active','Existing account key'),mk('cred-revoked','Historical key','revoked')];
let secrets = [{id:'fixture-vault-openai',name:'Development OpenAI',service:'openai',type:'api_key',isActive:true,usageCount:null,last4:'xxxx',cryptoFormat:'asrust-v1'}];
let calls = window.fixtureCalls = [];
const services = [
 {serviceName:'openai',label:'OpenAI',kind:'model',credentialType:'api_key',credentialEligible:true,isActive:true,isSystem:true,sortPriority:1,capabilities:['models.list'],metadata:{},credentialFields:[]},
 {serviceName:'registered-runtime',label:'Registered runtime',kind:'runtime',credentialType:'api_key',credentialEligible:false,isActive:true,isSystem:true,sortPriority:2,capabilities:[],metadata:{},credentialFields:[]},
];
const host = {
 listCredentials:async()=>credentials.slice(),
 listCredentialAccess:async()=>({role:window.fixtureDenied?'member':'owner',canView:true,canCreate:!window.fixtureDenied,canRotate:!window.fixtureDenied,canRevoke:!window.fixtureDenied,canViewUsage:true,spendControlsSupported:false,subjectTypes:['account','repo']}),
 listCredentialSubjects:async()=>[{type:'account',id:'test-account',label:'Current account'},{type:'repo',id:'test-repo',label:'Example repository'}],
 listPermissionOptions:async()=>[{key:'repository.read',domain:'repository',verb:'read',description:'Read repository',mutating:false,serviceSupported:true},{key:'repository.write',domain:'repository',verb:'write',description:'Write repository',mutating:true,serviceSupported:true}],
 mintCredential:async(input)=>{calls.push(['mint',input]);const item={...mk('cred-new',input.name),kind:input.kind,subjectType:input.subjectType,subjectId:input.subjectId,scopes:input.scopes};credentials.push(item);return {credential:item,secretOnce:'aak_synthetic_one_time_fixture',env:'AGENTSAM_API_KEY'};},
 rotateCredential:async(id)=>{calls.push(['rotate',id]);const item={...mk('cred-rotated','Replacement key'),rotatedFrom:id};credentials.push(item);return{credential:item,secretOnce:'aak_synthetic_replacement_fixture',env:'AGENTSAM_API_KEY'};},
 revokeCredential:async(id)=>{calls.push(['revoke',id]);credentials=credentials.map(item=>item.id===id?{...item,status:'revoked'}:item);},
 listServices:async()=>({services,canManage:false}),
 listSecrets:async()=>secrets.slice(),
 createSecret:async(input)=>{calls.push(['secret-create',{service:input.service,name:input.name}]);secrets.push({id:'fixture-vault-new',service:input.service,name:input.name,type:input.type,isActive:true,usageCount:null,cryptoFormat:'asrust-v1'});},
 listVaultDiagnostics:async()=>secrets.map(item=>({id:item.id,status:'custody_probe_required',format:'asrust-v1',expired:false})),
 revokeSecret:async(id)=>{calls.push(['secret-revoke',id]);secrets=secrets.filter(item=>item.id!==id);},
};
function App(){const [view,setView]=useState('credentials');return <main className="mx-auto max-w-[1480px] space-y-5 p-3 sm:p-6 agentsam-settings-root"><nav className="flex flex-wrap gap-2">{['credentials','secrets','services'].map(v=><button key={v} className="rounded-lg border border-border px-3 py-2" onClick={()=>setView(v)}>{v} page</button>)}</nav><SettingsKeysPage key={view} host={host} view={view}/></main>}
createRoot(document.getElementById('root')).render(<App/>);
`;
const bundle=await build({absWorkingDir:root,stdin:{contents:fixture,loader:'tsx',resolveDir:root},jsx:'automatic',platform:'browser',bundle:true,write:false,format:'iife',define:{'process.env.NODE_ENV':'"production"'}});
let browser;
try {
 const options={headless:true,args:['--no-sandbox']};
 if(process.env.CHROME_PATH)options.executablePath=process.env.CHROME_PATH;
 browser=await chromium.launch(options);
 for(const viewport of [{width:1600,height:900},{width:390,height:844}]){
   const page=await browser.newPage({viewport,deviceScaleFactor:1});
   const faults=[];page.on('pageerror',error=>faults.push(error.message));
   await page.setContent('<!doctype html><html class="dark"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div></html>');
   await page.addStyleTag({content:css});
   await page.addScriptTag({content:bundle.outputFiles[0].text});
   await page.getByRole('button',{name:'Existing account key',exact:true}).waitFor();
   const screenshot=async(name)=>{
     const sizes=await page.evaluate(()=>({doc:document.documentElement.scrollWidth,w:window.innerWidth}));
     assert.ok(sizes.doc<=sizes.w+1,name+' horizontal overflow '+JSON.stringify(sizes));
     await page.screenshot({path:resolve(output,viewport.width+'-'+name+'.png'),fullPage:true});
   };
   assert.equal(await page.getByRole('button',{name:'Historical key'}).count(),0);
   await screenshot('credentials');
   await page.getByLabel('Filter credential status').selectOption('historical');
   await page.getByRole('button',{name:'Historical key'}).waitFor();
   await page.getByLabel('Filter credential status').selectOption('active');
   await page.getByRole('button',{name:'Existing account key',exact:true}).click();
   await page.getByRole('dialog',{name:'Existing account key'}).waitFor();
   assert.equal(await page.getByText('Account owner',{exact:true}).count(),1);
   await page.getByRole('button',{name:'Close dialog'}).click();
   await page.getByRole('button',{name:'Create credential',exact:true}).click();
   await page.getByRole('button',{name:/Service credential/}).click();
   await page.getByLabel('Name',{exact:true}).fill('Repository automation');
   await page.getByLabel('Authorized subject type').selectOption('repo');
   await page.getByLabel('Resource',{exact:true}).selectOption('test-repo');
   await page.getByRole('button',{name:'Continue'}).click();
   await page.getByRole('checkbox',{name:/repository.read/}).check();
   assert.equal(await page.getByLabel('Expiration',{exact:true}).inputValue(),'30 days');
   await screenshot('credential-permissions');
   await page.getByRole('button',{name:'Continue'}).click();
   await page.getByRole('button',{name:'Close dialog'}).click();
   assert.equal(await page.evaluate(()=>window.fixtureCalls.length),0,'cancel must not issue');
   // Issue a second synthetic credential and prove one-time value cleanup.
   await page.getByRole('button',{name:'Create credential',exact:true}).click();
   await page.getByLabel('Name',{exact:true}).fill('Fixture new credential');
   await page.getByRole('button',{name:'Continue'}).click();
   await page.getByRole('checkbox',{name:/repository.read/}).check();
   await page.getByRole('button',{name:'Continue'}).click();
   await page.getByRole('button',{name:'Issue credential'}).click();
   await page.getByRole('dialog',{name:'Credential issued'}).waitFor();
   assert.equal(await page.getByLabel('One-time credential',{exact:true}).getAttribute('type'),'password','masked value uses protected input');
   assert.equal(await page.locator('dialog input[type=password]').inputValue(),'aak_synthetic_one_time_fixture');
   await page.getByRole('button',{name:'Done',exact:true}).click();
   assert.equal(await page.locator('input[value="aak_synthetic_one_time_fixture"]').count(),0);
   await page.getByRole('button',{name:'Fixture new credential',exact:true}).waitFor();
   await page.getByRole('button',{name:'Issue replacement for Existing account key'}).click();
   await page.getByRole('button',{name:'Issue replacement',exact:true}).click();
   await page.getByRole('dialog',{name:'Replacement credential issued'}).waitFor();
   await page.getByRole('button',{name:'Done',exact:true}).click();
   await page.getByRole('button',{name:'Replacement key',exact:true}).waitFor();
   assert.equal(await page.getByRole('button',{name:'Existing account key',exact:true}).count(),1);
   await page.getByRole('button',{name:'Revoke Existing account key'}).click();
   await page.getByRole('button',{name:'Cancel',exact:true}).click();
   assert.equal(await page.evaluate(()=>window.fixtureCalls.filter(c=>c[0]==='revoke').length),0);
   await page.getByRole('button',{name:'secrets page',exact:true}).click();
   await page.getByRole('button',{name:'Development OpenAI',exact:true}).waitFor();
   await screenshot('vault');
   await page.getByRole('button',{name:'Check custody'}).click();
   await page.getByText('Custody probe required',{exact:true}).waitFor();
   await page.getByRole('button',{name:'Add secret',exact:true}).click();
   await page.getByLabel('Name',{exact:true}).fill('Development OpenAI');
   await page.locator('dialog input[type=password]').fill('fixture-only-secret');
   assert.ok(await page.getByRole('button',{name:'Save secret',exact:true}).isDisabled(),'existing name cannot replace');
   await page.getByRole('button',{name:'Cancel',exact:true}).click();
   assert.equal(await page.evaluate(()=>window.fixtureCalls.filter(c=>c[0]==='secret-create').length),0);
   await page.getByRole('button',{name:'services page',exact:true}).click();
   await page.getByRole('button',{name:'Registered runtime',exact:true}).waitFor();
   assert.equal(await page.getByRole('button',{name:'Connect',exact:true}).count(),0,'runtime registry is not credential eligibility');
   await screenshot('services');
   await page.evaluate(()=>{window.fixtureDenied=true;});
   await page.getByRole('button',{name:'credentials page',exact:true}).click();
   await page.getByRole('button',{name:'Existing account key',exact:true}).waitFor();
   assert.ok(await page.getByRole('button',{name:'Create credential',exact:true}).isDisabled(),'backend access evidence must deny issuance');
   assert.equal(await page.getByRole('button',{name:'Issue replacement for Existing account key'}).count(),0);
   assert.deepEqual(faults,[],'No browser runtime errors');
   await page.close();
   console.log('PASS '+viewport.width+'x'+viewport.height+' — cancel, subject picker, issue, replacement retention, Vault duplicate prevention, service trust, access denial, no overflow or page errors');
 }
 console.log('SYNTHETIC SCREENSHOTS '+output);
} finally {if(browser)await browser.close();}
