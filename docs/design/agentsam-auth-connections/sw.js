// UI preview assets only. Never cache API/auth responses, tokens or user data.
const CACHE = 'agentsam-auth-preview-v2';
const paths = ['index.html','connections.html','connections.css','connections.js','auth-theme.css','portal.js','manifest.webmanifest','assets/agentsam-mark.svg','assets/auth-background-wide.webp','assets/auth-background-compact.webp','assets/icon-192.png','assets/icon-512.png','assets/icon-maskable.png','assets/preview-qr.svg'];
const urls = new Set(paths.map(p => new URL(p,self.registration.scope).href));
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c=>c.addAll([...urls]))));
self.addEventListener('activate', e=>e.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k.startsWith('agentsam-auth-preview-')&&k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',e=>{
 const r=e.request,u=new URL(r.url);
 if(r.method!=='GET'||u.origin!==self.location.origin||u.search) return;
 if(r.mode==='navigate'&&(u.href===self.registration.scope||u.href===new URL('index.html',self.registration.scope).href)){
   e.respondWith(fetch(r).catch(()=>caches.open(CACHE).then(c=>c.match(new URL('index.html',self.registration.scope).href))));return;
 }
 if(urls.has(u.href)&&r.mode!=='navigate')e.respondWith(caches.open(CACHE).then(c=>c.match(r)).then(hit=>hit||fetch(r)));
});
