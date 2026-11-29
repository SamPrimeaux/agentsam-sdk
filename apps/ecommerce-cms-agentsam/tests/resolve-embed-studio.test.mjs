import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const root = new URL('../',import.meta.url);
const read = p=>readFileSync(new URL(p,root),'utf8');
const server=fileURLToPath(new URL('scripts/preview-sdk-showcase.mjs',root));
test('agentsam-embeds is the sole owner of storefront definitions; providers do not define embeds',()=>{
 const core=JSON.parse(read('agentsam.app.json'));
 const resend=JSON.parse(read('apps/resend/agentsam.package.json'));
 const embedPack=JSON.parse(read('../../packages/agentsam-embeds/agentsam.embeds.json'));
 const embeds=embedPack.storefront_embeds;
 assert.equal(core.storefront_embeds,undefined);
 assert.equal(resend.storefront_embeds,undefined);
 assert.deepEqual(embeds.map(e=>e.key).sort(),[
  'announcement_bar','announcement_modal','contact_form','customer_billing','form_inline','form_popup',
  'grow_capture','newsletter_modal','newsletter_subscribe','store_chat'
 ].sort());
 for(const embed of embeds){
  assert.ok(embed.default_config,embed.key);
  assert.ok(embed.permissions?.length,embed.key);
  assert.ok(embed.surfaces.includes('storefront_embed'),embed.key);
  assert.ok(embed.editor_fields?.length,embed.key+' editor schema');
  if(embed.key.startsWith('newsletter')) {
   assert.deepEqual(embed.default_config.required_fields,['email','first_name']);
   assert.equal(embed.default_config.double_opt_in,true);
   assert.equal(embed.default_config.fields.includes('last_name'),false);
   assert.ok(embed.capabilities.includes('email.send'));
  }
 }
 assert.equal(resend.configuration.credential_secret,'RESEND_API_KEY');
});
test('CMS embed review uses the packaged catalog and server-verified installation APIs',()=>{
 const embeds=read('frontend/static/js/theme-embed-review.js');
 assert.match(embeds,/catalog-resources/);
 assert.match(embeds,/installable/);
 assert.match(embeds,/Preview only/);
 assert.match(embeds,/catalog-installed/);
 assert.match(embeds,/catalog-saved/);
 assert.doesNotMatch(embeds,/function embedSettings\(app, config\)/);
});

test('typed signup contract requires first name without a table NOT NULL, and blocks suppressed contacts', async ()=>{
 const {validateSignupFields,allowsSubscriptionTransition}=await import('../backend/cms/storefront-embed-contract.ts');
 const config={required_fields:['email','first_name']};
 assert.deepEqual(validateSignupFields({email:'alex@example.com'},config),{ok:false,error:'first_name is required'});
 assert.deepEqual(validateSignupFields({email:'alex@example.com',first_name:'Alex'},config),{
  ok:true,fields:{email:'alex@example.com',first_name:'Alex',last_name:null}
 });
 assert.equal(allowsSubscriptionTransition('pending'),true);
 for(const status of ['bounced','complained','unsubscribed'])assert.equal(allowsSubscriptionTransition(status),false);
});

test('local server serves the real Resolve app, manifest-driven catalog, and refuses writes',async t=>{
 const port=4373, origin='http://127.0.0.1:'+port;
 const child=spawn(process.execPath,[server],{env:{...process.env,PORT:String(port)},stdio:'ignore'});
 t.after(()=>child.kill('SIGTERM'));
 let started=false;
 for(let i=0;i<50;i++){
  try{const r=await fetch(origin+'/admin/theme-editor?slug=home&showcase=resolve');if(r.ok){started=true;break}}catch{}
  await new Promise(resolve=>setTimeout(resolve,75));
 }
 assert.equal(started,true,'SDK local preview running');
 for(const path of ['/admin/js/resolve-studio.js','/admin/js/resolve-preview-bridge.js',
 '/themes/resolve/demo/?studio_preview=1','/themes/resolve/demo/assets/index-BSaLpPG1.css',
 '/themes/resolve/demo/assets/index-BSaLpPG1.css','/api/admin/cms/embed-catalog']){
  const response=await fetch(origin+path);
  assert.equal(response.status,200,path);
 }
 const catalog=await (await fetch(origin+'/api/admin/cms/embed-catalog')).json();
 assert.equal(catalog.preview_only,true);
 assert.equal(catalog.apps.length,10);
 assert.equal(catalog.apps.find(x=>x.key==='newsletter_modal').provider,'embeds');
 assert.equal(catalog.apps.find(x=>x.key==='newsletter_modal').provider_name,'Storefront embeds');
 assert.equal(catalog.apps.find(x=>x.key==='newsletter_modal').connection_status,'preview_only');
 const supplier=await (await fetch(origin+'/api/admin/completeful/catalog?limit=24')).json();
 assert.deepEqual(supplier.items,[]);
 assert.equal(supplier.status,'not_connected');
 assert.equal(Object.hasOwn(supplier,'sample_source'),false);
 const supplierStatus=await (await fetch(origin+'/api/admin/completeful/status')).json();
 assert.equal(supplierStatus.connected,false);
 const sync=await fetch(origin+'/api/admin/completeful/catalog/sync',{method:'POST'});
 assert.equal(sync.status,409);
 assert.equal((await sync.json()).error,'provider_not_connected');
 const html=await (await fetch(origin+'/themes/resolve/demo/?studio_preview=1')).text();
 assert.match(html,/resolve-preview-bridge\.js/);
 assert.match(html,/index-BSaLpPG1\.css/);
 const clean=await (await fetch(origin+'/themes/resolve/demo/')).text();
 assert.doesNotMatch(clean,/resolve-preview-bridge\.js/);
 const write=await fetch(origin+'/api/admin/cms/pages/home',{method:'PUT',headers:{'Content-Type':'application/json'},body:'{}'});
 assert.notEqual(write.status,200);
});
