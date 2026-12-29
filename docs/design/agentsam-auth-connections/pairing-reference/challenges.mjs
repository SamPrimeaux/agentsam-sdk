// Runtime-neutral Web Crypto primitives. NOT a complete pairing service.
// Call ONLY from trusted Worker/service code. Never bundle HMAC secrets into the client.
const encoder=new TextEncoder();
const alphabet='23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
function unbiased(n, c=globalThis.crypto){
 if(!Number.isSafeInteger(n)||n<2||n>0x100000000)throw new RangeError('invalid range');
 const max=2**32-(2**32%n),a=new Uint32Array(1);
 do{c.getRandomValues(a)}while(a[0]>=max);
 return a[0]%n;
}
export function emailPin(c=globalThis.crypto){return String(unbiased(100_000_000,c)).padStart(8,'0')}
export function manualCode(c=globalThis.crypto){return Array.from({length:8},()=>alphabet[unbiased(alphabet.length,c)]).join('')}
export function opaqueReference(c=globalThis.crypto){const b=c.getRandomValues(new Uint8Array(24));return Array.from(b,x=>x.toString(16).padStart(2,'0')).join('')}
export function formatManualCode(code){if(!/^[2-9A-HJ-NP-Z]{8}$/.test(code))throw new Error('invalid code');return code.slice(0,4)+'-'+code.slice(4)}
export function normalizeManualCode(code){const s=String(code).trim().toUpperCase().replace(/-/g,'');if(!/^[2-9A-HJ-NP-Z]{8}$/.test(s))throw new Error('invalid code');return s}
export function normaliseEmailPin(pin){const s=String(pin).trim().replace(/[ -]/g,'');if(!/^\d{8}$/.test(s))throw new Error('invalid PIN');return s}
export function verificationURL(configuredOrigin,ref){
 if(!/^[0-9a-f]{48}$/.test(ref))throw new Error('invalid pairing reference');
 const origin=new URL(configuredOrigin);
 if(origin.protocol!=='https:'||origin.username||origin.password||origin.pathname!=='/'||origin.search||origin.hash)throw new Error('expected configured HTTPS origin');
 const u=new URL('/connect',origin);u.hash=new URLSearchParams({request:ref}).toString();return u.toString();
}
export async function importKey(raw,c=globalThis.crypto){
 if(!(raw instanceof Uint8Array)||raw.length<32)throw new Error('use a dedicated random 256-bit or larger HMAC key');
 return c.subtle.importKey('raw',raw,{name:'HMAC',hash:'SHA-256'},false,['sign','verify'])
}
// Use a distinct purpose per channel and challenge revision. Never trust binding values from a claimant.
function payload(binding,code){
 const fields=['purpose','accountId','hostId','requestId','revision'];
 for(const k of fields)if(typeof binding[k]!=='string'||!binding[k])throw new Error('missing binding '+k);
 return encoder.encode(JSON.stringify(['agentsam-pairing-v1',...fields.map(k=>binding[k]),code]));
}
export async function codeMac(key,binding,code,c=globalThis.crypto){return new Uint8Array(await c.subtle.sign('HMAC',key,payload(binding,code)))}
export async function matchesCode(key,binding,code,mac,c=globalThis.crypto){return c.subtle.verify('HMAC',key,mac,payload(binding,code))}
