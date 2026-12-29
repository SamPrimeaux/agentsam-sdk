import {test} from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {emailPin,manualCode,formatManualCode,normalizeManualCode,normaliseEmailPin,opaqueReference,verificationURL,importKey,codeMac,matchesCode} from './challenges.mjs';
test('random formats; leading zero; reject non-HTTPS origins',()=>{
 for(let i=0;i<100;i++){assert.match(emailPin(webcrypto),/^\d{8}$/);const code=manualCode(webcrypto);assert.match(code,/^[2-9A-HJ-NP-Z]{8}$/);assert.equal(normalizeManualCode(formatManualCode(code)),code)}
 assert.equal(normaliseEmailPin('0012 3456'),'00123456');
 const ref=opaqueReference(webcrypto);assert.match(ref,/^[a-f0-9]{48}$/);assert.equal(verificationURL('https://example.invalid',ref),'https://example.invalid/connect#request='+ref);
 assert.throws(()=>verificationURL('http://example.invalid',ref));assert.throws(()=>verificationURL('https://user@example.invalid',ref));
});
test('MAC is bound to purpose, account, target, request and revision',async()=>{
 const key=await importKey(webcrypto.getRandomValues(new Uint8Array(32)),webcrypto);
 const b={purpose:'email-pairing',accountId:'a',hostId:'h',requestId:'r',revision:'1'};
 const code='00012345',mac=await codeMac(key,b,code,webcrypto);
 assert.equal(await matchesCode(key,b,code,mac,webcrypto),true);
 for(const k of Object.keys(b))assert.equal(await matchesCode(key,{...b,[k]:'other'},code,mac,webcrypto),false);
 assert.equal(await matchesCode(key,b,'00012346',mac,webcrypto),false);
});
