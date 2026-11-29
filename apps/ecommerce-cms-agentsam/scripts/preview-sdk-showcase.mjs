#!/usr/bin/env node
/* Local non-production UI preview; does not connect to customer databases. */
import http from 'node:http';
import {readFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {getRegistryPage} from '../backend/cms/registry.js';
import {listThemeStoreProducts} from '../../../packages/catalog/src/theme-products.mjs';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const staticRoot=path.join(root,'frontend/static');
const distRoot=path.join(root,'frontend/dist');
// Theme source remains owned by the sibling Theme Store repository.
const themeStoreRoot=path.resolve(process.env.IAM_THEME_STORE_ROOT || path.join(process.env.HOME || '.', 'inneranimalmedia-theme-store'));
const themeResolveRoot=path.join(themeStoreRoot,'packages/theme-resolve');
const {RESOLVE_PORTAL_TEMPLATES,portalCmsPage,portalTemplateForSlug,portalTemplateForPath}=
  await import(pathToFileURL(path.join(themeResolveRoot,'src/portal-templates.mjs')).href);
const resolvePortalRoot=path.join(themeResolveRoot,'site/portal');

const themeSiteRoot=path.join(themeResolveRoot,'site');
function find(pathname) {
  const clean=decodeURIComponent(String(pathname||'/').split('?')[0]).replace(/\\/g,'/');
  const portalPrefix='/themes/resolve/demo';
  if(clean===portalPrefix || clean===portalPrefix+'/') return path.join(resolvePortalRoot,'index.html');
  if(clean.startsWith(portalPrefix+'/portal/')){
    const relative=clean.slice((portalPrefix+'/portal/').length).replace(/^\/+/, '');
    const candidate=path.resolve(resolvePortalRoot,relative||'index.html');
    if(candidate.startsWith(path.resolve(resolvePortalRoot)+path.sep) && path.extname(candidate) && existsSync(candidate)) return candidate;
    if(!path.extname(candidate)){
      const index=path.join(candidate,'index.html');
      if(index.startsWith(path.resolve(resolvePortalRoot)+path.sep) && existsSync(index)) return index;
    }
    return null;
  }
  const assetsPrefix='/themes/resolve/demo/assets/';
  if(clean.startsWith(assetsPrefix)){
    const relative=clean.slice(assetsPrefix.length).replace(/^\/+/, '');
    const candidate=path.resolve(themeSiteRoot,'assets',relative);
    return candidate.startsWith(path.resolve(themeSiteRoot)+path.sep) && existsSync(candidate) ? candidate : null;
  }
  let relative=clean.replace(/^\/+/, '') || 'index.html';
  if(relative.startsWith('admin/')) relative=relative.slice('admin/'.length);
  for(const base of [staticRoot,distRoot]){
    const candidate=path.resolve(base,relative);
    if(!candidate.startsWith(path.resolve(base)+path.sep)) continue;
    if(path.extname(candidate)){
      if(existsSync(candidate)) return candidate;
      continue;
    }
    const index=path.join(candidate,'index.html');
    if(index.startsWith(path.resolve(base)+path.sep) && existsSync(index)) return index;
    const html=candidate+'.html';
    if(html.startsWith(path.resolve(base)+path.sep) && existsSync(html)) return html;
  }
  return null;
}

const storefrontManifestPath=path.resolve(root,'../../packages/agentsam-embeds/agentsam.embeds.json');
let themeStoreProductsPromise=null;
const getThemeStoreProducts=()=>{
 if(!themeStoreProductsPromise) themeStoreProductsPromise=listThemeStoreProducts().catch(error=>{themeStoreProductsPromise=null;throw error;});
 return themeStoreProductsPromise;
};
const spa=new Set(['analytics','account','products/create','products/help/artwork']);
const port=Number(process.env.PORT||4178);
if(!Number.isInteger(port)||port<1||port>65535)throw new Error('PORT must be a valid TCP port');
const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.mjs':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.webp':'image/webp','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.woff2':'font/woff2','.json':'application/json'};
const server=http.createServer(async(req,res)=>{
 try{
  const requestUrl=new URL(req.url,'http://localhost');
  const pathname=decodeURIComponent(requestUrl.pathname);
  const themePreviewRoute=pathname.match(/^\/themes\/([a-z][a-z0-9-]{0,62})\/demo(?:\/(.*))?$/);
  const resolveSuffix=themePreviewRoute?.[2]||'';
  const isResolvePortal=themePreviewRoute?.[1]==='resolve' && (resolveSuffix==='' || resolveSuffix.startsWith('assets/') || resolveSuffix.startsWith('portal/'));
  if(themePreviewRoute && !isResolvePortal){
   const product=(await getThemeStoreProducts()).find(item=>item.slug===themePreviewRoute[1] && item.preview_url);
   if(!product){res.writeHead(404,{'Content-Type':'text/plain'});res.end('Theme Store preview not found');return;}
   const segments=(themePreviewRoute[2]||'').split('/').filter(Boolean);
   if(segments.some(segment=>segment==='.'||segment==='..')){res.writeHead(400);res.end();return;}
   const suffix=segments.map(encodeURIComponent).join('/')+((themePreviewRoute[2]||'').endsWith('/')&&segments.length?'/':'');
   const target=new URL(suffix,product.preview_url);
   res.writeHead(302,{Location:target.href,'Cache-Control':'no-store'});res.end();return;
  }
  // Localhost is the Resolve commerce design studio. A bare editor URL must
  // never fall into a disconnected Violet production mode and show a white iframe.
  if(pathname==='/admin/theme-editor' && !requestUrl.searchParams.has('showcase') && requestUrl.searchParams.get('ui_review')!=='1'){
    requestUrl.searchParams.set('showcase','resolve');
    if(!requestUrl.searchParams.has('slug'))requestUrl.searchParams.set('slug','home');
    res.writeHead(302,{Location:requestUrl.pathname+requestUrl.search});
    res.end();return;
  }
  if(pathname.startsWith('/theme-packages/') || pathname.startsWith('/cf-fonts/')){
   const assetUrl=new URL(requestUrl.pathname+requestUrl.search,'https://themes.inneranimalmedia.com');
   res.writeHead(302,{Location:assetUrl.href,'Cache-Control':'no-store'});res.end();return;
  }
  if(pathname==='/api/admin/completeful/catalog' && req.method==='GET'){
   res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'});
   res.end(JSON.stringify({items:[],pagination:{total:0,has_more:false},status:'not_connected',message:'Connect a live Completeful provider to load its catalog.'}));
   return;
  }
  if(pathname==='/api/admin/completeful/status' && req.method==='GET'){
   res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'});
   res.end(JSON.stringify({connected:false,status:'not_connected',sync:null}));
   return;
  }
  if(pathname==='/api/admin/completeful/catalog/sync' && req.method==='POST'){
   res.writeHead(409,{'Content-Type':'application/json','Cache-Control':'no-store'});
   res.end(JSON.stringify({ok:false,error:'provider_not_connected'}));
   return;
  }
  const completefulDetail=pathname.match(/^\/api\/admin\/completeful\/catalog\/([^/]+)$/);
  if(completefulDetail && req.method==='GET'){
   res.writeHead(404,{'Content-Type':'application/json','Cache-Control':'no-store'});
   res.end(JSON.stringify({error:'not_found',status:'not_connected'}));
   return;
  }
  if(pathname==='/api/admin/store/online'){
   if(req.method!=='GET'){res.writeHead(405,{'Content-Type':'application/json'});res.end(JSON.stringify({error:'read_only'}));return}
   // An SDK-scoped, read-only store overview. Absence of a verified installed
   // theme must not be misrepresented as an active theme or a published draft.
   const payload={
     store:null,
     active_theme:null,draft_themes:[],
     performance:{period_days:30,lcp_ms:null,inp_ms:null,cls:null,sessions_desktop:null,sessions_mobile:null},
     installation:{status:'not_connected',required:['tenant_session','cms_themes','cms_pages','cms_page_sections','cms_assets']}
   };
   res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(payload));return;
  }
  if(pathname==='/api/admin/cms/embed-catalog' && req.method==='GET'){
   const manifest=JSON.parse(await readFile(storefrontManifestPath,'utf8'));
   const apps=(manifest.storefront_embeds||[]).filter(embed=>embed.installable!==false).map(embed=>({
     ...embed,provider:manifest.id,provider_name:manifest.name,
     installed:true,connection_status:'preview_only'
   }));
   res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'});
   res.end(JSON.stringify({ok:true,preview_only:true,apps}));return;
  }
  if(pathname==='/api/admin/theme-products' && req.method==='GET'){
    const products=await getThemeStoreProducts();
    res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'});
    res.end(JSON.stringify({ok:true,preview_only:true,products}));return;
  }
  if(pathname==='/api/admin/cms/pages' && req.method==='GET'){
   res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'});
   res.end(JSON.stringify({pages:['home','shop','about'].map(slug=>({
     slug,title:getRegistryPage(slug).title,live_route:slug==='home'?'/':'/'+slug
   })).concat(RESOLVE_PORTAL_TEMPLATES.map(page=>({
     slug:page.slug,title:page.title,live_route:'/themes/resolve/demo/portal/'+page.path,
     status:'draft',template_key:page.template_key,preview_only:true
   })))}));return;
  }
  const portalSlug=pathname.match(/^\/api\/admin\/cms\/pages\/(resolve-[a-z0-9-]+)$/);
  const portalDef=portalSlug && portalTemplateForSlug(portalSlug[1]);
  if(portalDef && req.method==='GET'){
    res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'});
    res.end(JSON.stringify({page:portalCmsPage(portalDef),seeded:false,preview_only:true}));return;
  }
  if(pathname==='/api/admin/cms/resolve-portal/templates' && req.method==='GET'){
    res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'});
    res.end(JSON.stringify({templates:RESOLVE_PORTAL_TEMPLATES,preview_only:true}));return;
  }
  const previewPage=pathname.match(/^\/api\/admin\/cms\/pages\/(home|shop|about|site)$/);
  if(previewPage && req.method==='GET'){
   res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'});
   res.end(JSON.stringify({page:getRegistryPage(previewPage[1]),seeded:false}));return;
  }
  if(pathname==='/api/admin/cms/themes' && req.method==='GET'){
   const products=await getThemeStoreProducts();
   const themes=products.map(product=>({slug:product.slug,name:product.name,state:'preview'}));
   res.writeHead(200,{'Content-Type':'application/json'});
   res.end(JSON.stringify({ok:true,active_theme:null,preview_theme:null,themes,content_version:1}));return;
  }
  if(pathname==='/api/admin/cms/registry' && req.method==='GET'){
   res.writeHead(200,{'Content-Type':'application/json'});
   res.end(JSON.stringify({registry:[],sections:[]}));return;
  }
  if(pathname==='/api/admin/collections'){res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({collections:[]}));return}
  if(pathname.startsWith('/api/')){res.writeHead(503,{'Content-Type':'application/json'});res.end(JSON.stringify({error:'preview_only',message:'This is an isolated UI preview. Backend APIs and tenant data are not connected.'}));return}
  if(req.method!=='GET'&&req.method!=='HEAD'){res.writeHead(405);res.end();return}
  let target=(pathname==='/admin/product-edit' && /^\d+$/.test(new URL(req.url,'http://localhost').searchParams.get('id')||''))?path.join(staticRoot,'product-edit.html'):find(pathname,req.headers.referer);
  if(!target){
    if(pathname.startsWith('/themes/resolve/demo/portal/')){
      res.writeHead(404,{'Content-Type':'text/plain','Cache-Control':'no-store'});
      res.end('Resolve portal route not found');return;
    }
    res.writeHead(302,{Location:'/admin/home'});res.end();return;
  }
  target=path.resolve(target);
  if(![staticRoot,distRoot,path.join(root,'frontend'),themeSiteRoot].some(x=>target.startsWith(path.resolve(x)+path.sep))){res.writeHead(403);res.end();return}
  let data=await readFile(target);
  const ext=path.extname(target);
  if(ext==='.html'){
   let html=data.toString();
   if(target===path.join(resolvePortalRoot,'index.html'))
     html=html.replaceAll('__RESOLVE_PORTAL_BASE__','/themes/resolve/demo/portal/');
   if(requestUrl.searchParams.get('showcase')==='resolve' || requestUrl.searchParams.has('studio_preview')){
     // Keep the template's source and preview behavior, but scope canonical URLs to this local preview.
     html=html.replaceAll('https://example.com',requestUrl.origin);
     if(!html.includes('resolve-preview-bridge.js'))
       html=html.replace('</body>','<script src="/admin/js/resolve-preview-bridge.js" defer></script></body>');
   }
   data=Buffer.from(html);
  }
  res.writeHead(200,{'Content-Type':mime[ext]||'application/octet-stream','Cache-Control':'no-store'});if(req.method==='HEAD')res.end();else res.end(data);
 }catch(e){res.writeHead(e.code==='ENOENT'?404:500,{'Content-Type':'text/plain'});res.end(String(e.message||e))}
});
server.listen(port,'127.0.0.1',()=>console.log('AgentSam SDK preview on http://127.0.0.1:'+port+'/admin/home'));
