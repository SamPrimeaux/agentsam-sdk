import {chromeApi} from './chrome-api.js';
declare const __AGENTSAM_SERVER_ORIGIN__: string;
export const origin = __AGENTSAM_SERVER_ORIGIN__;
export type Session = {session_id: string; account_id: string; expires_at: string | number | null; user: {email: string}};
const SESSION = 'agentsam.session';
const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
export async function login(): Promise<Session> {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(verifier))));
  const redirect = chromeApi.identity.getRedirectURL('oauth');
  const start = new URL('/api/oauth/google/start',origin);
  start.search = new URLSearchParams({client:'native',native_challenge:challenge,native_redirect:redirect}).toString();
  const result = await chromeApi.identity.launchWebAuthFlow({url:start.href,interactive:true});
  if (!result) throw new Error('Sign-in cancelled');
  const callback = new URL(result);
  const expected = new URL(redirect);
  if (callback.origin !== expected.origin || callback.pathname !== expected.pathname || callback.hash || callback.username || callback.password) throw new Error('Invalid sign-in callback');
  const handoff = callback.searchParams.get('handoff');
  if (!handoff || callback.searchParams.getAll('handoff').length !== 1) throw new Error('Sign-in did not return a handoff');
  const response = await fetch(new URL('/api/oauth/native/exchange',origin),{method:'POST',credentials:'omit',redirect:'error',headers:{'content-type':'application/json'},body:JSON.stringify({handoff,code_verifier:verifier})});
  if (!response.ok) throw new Error('Sign-in exchange failed ('+response.status+')');
  const session = await response.json() as Session;
  if (!session.session_id || !session.account_id || !session.user?.email) throw new Error('Sign-in returned no account session');
  await chromeApi.storage.session.set({[SESSION]:session});
  return session;
}
export async function getSession(): Promise<Session | null> {
  return (await chromeApi.storage.session.get(SESSION))[SESSION] as Session | undefined || null;
}
export async function api(path: string, init: RequestInit = {}): Promise<Response> {
  const session = await getSession();
  if (!session) throw new Error('Connect your AgentSam account first');
  const url = new URL(path,origin);
  if (url.origin !== origin || !url.pathname.startsWith('/api/')) throw new Error('Invalid server route');
  const headers = new Headers(init.headers);
  headers.set('Authorization','Bearer '+session.session_id);
  const response = await fetch(url,{...init,headers,credentials:'omit',redirect:'error'});
  if (response.status === 401) {
    await chromeApi.storage.session.remove(SESSION);
    throw new Error('Session expired. Connect again.');
  }
  return response;
}
export async function logout() {
  const session = await getSession();
  if (session) {
    const response = await api('/api/auth/logout',{method:'POST'});
    if (!response.ok) throw new Error('Server could not revoke the session');
  }
  await chromeApi.storage.session.remove(SESSION);
}
