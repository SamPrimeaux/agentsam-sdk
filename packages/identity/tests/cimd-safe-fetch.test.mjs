import assert from 'node:assert/strict';
import test from 'node:test';
import { createCimdSafeFetch, createDohResolver, isPrivateHostname, isPublicIpAddress } from '../src/oauth/cimd-safe-fetch.js';

const json = (body = { ok: true }, init = {}) => new Response(JSON.stringify(body), {
  headers: { 'content-type': 'application/json' }, ...init,
});

test('public IP validation: private, reserved, mapped and documentation ranges refused', () => {
  for (const ip of ['8.8.8.8', '1.1.1.1', '93.184.216.34', '2606:4700:4700::1111', '::ffff:8.8.8.8']) {
    assert.equal(isPublicIpAddress(ip), true, ip);
  }
  for (const ip of [
    '127.0.0.1', '10.0.0.5', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254',
    '100.64.0.1', '0.0.0.0', '192.0.2.1', '198.51.100.1', '203.0.113.1', '198.18.0.1',
    '224.0.0.1', '255.255.255.255', '::1', '::', 'fe80::1', 'fd00::1', 'ff02::1',
    '2001:db8::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1', '64:ff9b::a9fe:a9fe', 'not-an-ip', '999.1.1.1',
  ]) {
    assert.equal(isPublicIpAddress(ip), false, ip);
  }
});

test('private hostname policy: suffixes, single-label, integer spellings, literals', () => {
  for (const h of ['localhost', 'x.localhost', 'svc.internal', 'host.lan', 'printer', '2130706433', '0x7f000001', '127.0.0.1', '[::1]']) {
    assert.equal(isPrivateHostname(h), true, h);
  }
  for (const h of ['client.example.com', 'oauth.claude.ai', '8.8.8.8']) {
    assert.equal(isPrivateHostname(h), false, h);
  }
});

test('safe fetch: happy path validates DNS then fetches https with manual redirects', async () => {
  const seen = [];
  const safeFetch = createCimdSafeFetch({
    resolveDns: async (host) => { seen.push(['dns', host]); return ['93.184.216.34', '2606:2800:220:1:248:1893:25c8:1946']; },
    fetchImpl: async (url, init) => { seen.push(['fetch', url, init.redirect, init.method]); return json(); },
  });
  const res = await safeFetch('https://client.example.com/meta.json', { headers: { accept: 'application/json' } });
  assert.equal(res.ok, true);
  assert.deepEqual(seen, [['dns', 'client.example.com'], ['fetch', 'https://client.example.com/meta.json', 'manual', 'GET']]);
});

test('safe fetch: rebinding and private answers fail closed before any fetch', async () => {
  let fetches = 0;
  const mk = (answers) => createCimdSafeFetch({
    resolveDns: async () => answers,
    fetchImpl: async () => { fetches += 1; return json(); },
  });
  await assert.rejects(mk(['169.254.169.254'])('https://client.example.com/m'), /cimd_host_not_public/);
  await assert.rejects(mk(['93.184.216.34', '10.0.0.5'])('https://client.example.com/m'), /cimd_host_not_public/, 'one private answer poisons the name');
  await assert.rejects(mk(['::ffff:127.0.0.1'])('https://client.example.com/m'), /cimd_host_not_public/);
  await assert.rejects(mk([])('https://client.example.com/m'), /cimd_dns_unavailable/);
  assert.equal(fetches, 0);
});

test('safe fetch: https only, no credentials, private literals refused without DNS', async () => {
  let dns = 0;
  const safeFetch = createCimdSafeFetch({
    resolveDns: async () => { dns += 1; return ['8.8.8.8']; },
    fetchImpl: async () => json(),
  });
  for (const bad of ['http://client.example.com/m', 'https://user:pass@client.example.com/m',
    'https://client.example.com/m#frag', 'https://127.0.0.1/m', 'https://localhost/m', 'https://svc.internal/m']) {
    await assert.rejects(safeFetch(bad), /cimd_(url_invalid|host_not_public)/, bad);
  }
  assert.equal(dns, 0);
});

test('safe fetch: redirects refused, including redirect toward private space', async () => {
  const safeFetch = createCimdSafeFetch({
    resolveDns: async () => ['93.184.216.34'],
    fetchImpl: async () => new Response(null, { status: 302, headers: { location: 'https://169.254.169.254/latest/meta-data/' } }),
  });
  await assert.rejects(safeFetch('https://client.example.com/m'), /cimd_redirect_refused/);
});

test('safe fetch: timeout aborts a hanging metadata host', async () => {
  const safeFetch = createCimdSafeFetch({
    timeoutMs: 30,
    resolveDns: async () => ['93.184.216.34'],
    fetchImpl: (url, init) => new Promise((_, reject) => {
      // A real socket holds the event loop open; the abort timer alone does not.
      const socket = setTimeout(() => reject(new Error('timeout_not_applied')), 5000);
      init.signal.addEventListener('abort', () => { clearTimeout(socket); reject(init.signal.reason); });
    }),
  });
  await assert.rejects(safeFetch('https://client.example.com/m'));
});

test('DoH resolver: collects A/AAAA, ignores CNAME, fails closed on error status', async () => {
  const resolve = createDohResolver({
    fetchImpl: async (url) => {
      const type = new URL(url).searchParams.get('type');
      return json({
        Status: 0,
        Answer: type === 'A'
          ? [{ type: 5, data: 'target.example.net.' }, { type: 1, data: '93.184.216.34' }]
          : [{ type: 28, data: '2606:2800:220:1:248:1893:25c8:1946' }],
      });
    },
  });
  assert.deepEqual(await resolve('client.example.com'), ['93.184.216.34', '2606:2800:220:1:248:1893:25c8:1946']);
  const failing = createDohResolver({ fetchImpl: async () => json({ Status: 2 }) });
  await assert.rejects(failing('client.example.com'), /cimd_dns_unavailable/);
});
