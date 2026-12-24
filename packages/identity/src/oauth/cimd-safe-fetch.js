/**
 * SSRF / DNS-rebinding-safe transport for Client ID Metadata Documents.
 *
 * The authorization server must never fetch an attacker-chosen URL with a
 * bare platform fetch: the hostname is validated as a public DNS name, every
 * A/AAAA answer must be a public address, redirects are refused, and the
 * request is time-bounded. Size, content-type, cache TTL and document
 * validation stay in client-registration.js.
 *
 * Residual risk, stated plainly: in a fetch()-only runtime (Cloudflare
 * Workers) the connection cannot be pinned to the validated address, so a
 * hostile authoritative server could in principle answer differently to the
 * platform resolver than to the DoH check (TOCTOU). The checks below plus
 * https-only, no redirects, and Workers egress (which cannot reach private
 * address space) are the defense in depth available at this layer; a runtime
 * with socket access should pin the validated address instead.
 */

const PRIVATE_SUFFIX = /\.(?:localhost|local|internal|lan|home|corp|intranet)$/i;

function parseIpv4(value) {
  const parts = String(value).split('.');
  if (parts.length !== 4) return null;
  const octets = [];
  for (const part of parts) {
    if (!/^(?:0|[1-9]\d{0,2})$/.test(part)) return null;
    const n = Number(part);
    if (n > 255) return null;
    octets.push(n);
  }
  return octets;
}

function isPublicIpv4(o) {
  const [a, b, c] = o;
  if (a === 0 || a === 10 || a === 127) return false; // unspecified/this-host, private, loopback
  if (a === 169 && b === 254) return false; // link-local (cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return false; // private
  if (a === 192 && b === 168) return false; // private
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return false; // IETF special / TEST-NET-1
  if (a === 198 && (b === 18 || b === 19)) return false; // benchmarking
  if (a === 198 && b === 51 && c === 100) return false; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return false; // TEST-NET-3
  if (a === 100 && b >= 64 && b <= 127) return false; // CGNAT shared address space
  if (a >= 224) return false; // multicast + reserved + broadcast
  return true;
}

function parseIpv6(value) {
  let s = String(value).toLowerCase();
  if (s.startsWith('[') && s.endsWith(']')) s = s.slice(1, -1);
  if (!s.includes(':')) return null;
  // Embedded IPv4 tail, e.g. ::ffff:192.0.2.1
  const v4Tail = /(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  let tail = [];
  if (v4Tail) {
    const o = parseIpv4(v4Tail[1]);
    if (!o) return null;
    tail = [(o[0] << 8) | o[1], (o[2] << 8) | o[3]];
    s = s.slice(0, -v4Tail[1].length);
    if (s.endsWith(':') && !s.endsWith('::')) s = s.slice(0, -1);
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const parseHalf = (h) => (h === '' ? [] : h.split(':').map((g) => {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return NaN;
    return parseInt(g, 16);
  }));
  const left = parseHalf(halves[0]);
  const right = halves.length === 2 ? parseHalf(halves[1]) : [];
  if ([...left, ...right].some(Number.isNaN)) return null;
  const groups = halves.length === 2
    ? [...left, ...Array(Math.max(0, 8 - left.length - right.length - tail.length)).fill(0), ...right, ...tail]
    : [...left, ...tail];
  return groups.length === 8 ? groups : null;
}

function isPublicIpv6(g) {
  const [a, b] = g;
  if (g.every((x) => x === 0)) return false; // unspecified ::
  if (g.slice(0, 7).every((x) => x === 0) && g[7] === 1) return false; // loopback ::1
  if ((a & 0xffc0) === 0xfe80) return false; // link-local fe80::/10
  if ((a & 0xfe00) === 0xfc00) return false; // unique-local fc00::/7
  if ((a & 0xff00) === 0xff00) return false; // multicast
  if (a === 0x2001 && b === 0x0db8) return false; // documentation
  if (a === 0x0100 && (b & 0xffc0) === 0) return false; // discard-only 100::/64 (approx /64 check)
  // IPv4-mapped ::ffff:a.b.c.d and 6to4/NAT64 embeddings inherit the v4 verdict.
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) {
    return isPublicIpv4([g[6] >> 8, g[6] & 0xff, g[7] >> 8, g[7] & 0xff]);
  }
  if (a === 0x0064 && b === 0xff9b) {
    return isPublicIpv4([g[6] >> 8, g[6] & 0xff, g[7] >> 8, g[7] & 0xff]);
  }
  // Only global unicast 2000::/3 is public.
  return (a & 0xe000) === 0x2000;
}

/** True only for a syntactically valid, globally routable IP address. */
export function isPublicIpAddress(value) {
  const v4 = parseIpv4(value);
  if (v4) return isPublicIpv4(v4);
  const v6 = parseIpv6(value);
  if (v6) return isPublicIpv6(v6);
  return false;
}

/**
 * Hostnames that must never be fetched for client metadata: loopback/private
 * names and suffixes, IP literals that are not public, and single-label names
 * (intranet-style). Shared by CIMD and MCP discovery SSRF guards.
 */
export function isPrivateHostname(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/\.$/, '');
  if (!h) return true;
  if (h === 'localhost' || PRIVATE_SUFFIX.test(h)) return true;
  if (h.startsWith('[')) return !isPublicIpAddress(h); // IPv6 literal: only if public
  if (parseIpv4(h)) return !isPublicIpAddress(h);
  if (/^\d+$/.test(h) || /^0x[0-9a-f]+$/i.test(h)) return true; // integer/hex IP spellings
  if (!h.includes('.')) return true; // single-label intranet name
  return false;
}

/**
 * Default DNS resolver over DNS-over-HTTPS (Cloudflare). Returns every
 * A/AAAA answer; CNAMEs are followed by the resolver and the final address
 * records are what gets validated.
 */
export function createDohResolver({ fetchImpl = globalThis.fetch, endpoint = 'https://cloudflare-dns.com/dns-query', timeoutMs = 3000 } = {}) {
  return async function resolveDns(hostname) {
    const answers = [];
    for (const type of ['A', 'AAAA']) {
      const url = `${endpoint}?name=${encodeURIComponent(hostname)}&type=${type}`;
      const res = await fetchImpl(url, {
        method: 'GET', redirect: 'error',
        headers: { accept: 'application/dns-json' },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) throw new Error('cimd_dns_unavailable');
      const body = await res.json();
      if (body?.Status !== 0) throw new Error('cimd_dns_unavailable');
      for (const answer of body.Answer || []) {
        if (answer.type === 1 || answer.type === 28) answers.push(String(answer.data));
      }
    }
    return answers;
  };
}

/**
 * Build the fetch transport client-registration.js requires for CIMD.
 * Enforces: https only, no credentials/fragment, public hostname, every DNS
 * answer public, no redirects, bounded time. Throws on any violation;
 * callers map failures to invalid_client without leaking detail.
 */
export function createCimdSafeFetch({
  fetchImpl = globalThis.fetch,
  resolveDns = null,
  timeoutMs = 5000,
} = {}) {
  if (typeof fetchImpl !== 'function') throw new Error('cimd_safe_fetch_requires_fetch');
  const resolve = resolveDns || createDohResolver({ fetchImpl });
  return async function cimdSafeFetch(input, init = {}) {
    let url;
    try { url = new URL(String(input)); } catch { throw new Error('cimd_url_invalid'); }
    if (url.protocol !== 'https:' || url.username || url.password || url.hash) {
      throw new Error('cimd_url_invalid');
    }
    if (isPrivateHostname(url.hostname)) throw new Error('cimd_host_not_public');
    // IP literals were fully validated above; DNS names must resolve only to
    // public addresses — a single private answer poisons the whole name
    // (rebinding / split-horizon), so fail closed on any of them.
    if (!parseIpv4(url.hostname) && !url.hostname.startsWith('[')) {
      const answers = await resolve(url.hostname);
      if (!Array.isArray(answers) || answers.length === 0) throw new Error('cimd_dns_unavailable');
      if (answers.some((address) => !isPublicIpAddress(address))) throw new Error('cimd_host_not_public');
    }
    const signals = [AbortSignal.timeout(timeoutMs)];
    if (init.signal) signals.push(init.signal);
    const res = await fetchImpl(url.toString(), {
      ...init,
      method: 'GET',
      redirect: 'manual',
      signal: signals.length > 1 && typeof AbortSignal.any === 'function'
        ? AbortSignal.any(signals) : signals[0],
    });
    if ((res.status >= 300 && res.status < 400) || res.type === 'opaqueredirect') {
      await res.body?.cancel().catch(() => {});
      throw new Error('cimd_redirect_refused');
    }
    return res;
  };
}
