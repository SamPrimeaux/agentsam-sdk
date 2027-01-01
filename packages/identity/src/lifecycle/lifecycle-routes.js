import { createAccountLifecycle } from './account-lifecycle.js';
import { verifyPassword } from '../core/password-crypto.js';

export const LIFECYCLE_PATHS = Object.freeze([
  '/api/account/verify-email/request', '/api/account/verify-email/confirm',
  '/api/account/invitations', '/api/account/invitations/accept', '/api/account/onboarding',
  '/api/account/two-factor/request', '/api/account/two-factor/confirm', '/api/account/two-factor/disable',
  '/auth/verify-email', '/auth/invite', '/auth/onboarding',
]);

const json = (body, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'private, no-store' } });

const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const safePath = (value, fallback) => (typeof value === 'string' && !/[\u0000-\u0020\u007f\\]/.test(value) && /^\/(?![\/\\])/.test(value) ? value : fallback);

function page({ title, body, script = '' }) {
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title>
<style>*{box-sizing:border-box}body{margin:0;min-height:100vh;display:flex;flex-direction:column;background:radial-gradient(circle at 50% 35%,#10232e,#050609 70%);font-family:Inter,system-ui,-apple-system,sans-serif;color:#f4f8fa}
.wrap{flex:1;display:grid;place-items:center;padding:32px 16px}
main{width:min(440px,100%);padding:40px 36px;border:1px solid rgba(255,255,255,.12);border-radius:24px;background:rgba(28,40,50,.86);box-shadow:0 30px 80px rgba(0,0,0,.45);text-align:center}
.mark{width:84px;height:84px;margin:0 auto 22px;display:grid;place-items:center;border-radius:4px;background:#15181d}
h1{font-size:24px;margin:0 0 10px;letter-spacing:-.4px}p{line-height:1.6;color:#9fb0bd;margin:0 0 20px}strong{color:#f4f8fa;overflow-wrap:anywhere}
input{width:100%;padding:15px;font-size:24px;letter-spacing:8px;text-align:center;border-radius:12px;border:1px solid rgba(255,255,255,.14);background:rgba(0,0,0,.25);color:#fff;margin-bottom:14px}
.primary{display:block;width:100%;padding:16px;border:0;border-radius:14px;background:#3478f6;color:#fff;font-weight:700;font-size:15px;cursor:pointer;text-decoration:none}
.primary:disabled{opacity:.6}.link{display:inline-block;margin-top:16px;background:none;border:0;color:#4c94ff;font-weight:600;font-size:14px;cursor:pointer;text-decoration:none;font-family:inherit}
.reminders{display:block;text-align:left;margin:20px 0;line-height:1.5}.reminders input{width:auto;margin:0 8px 0 0;accent-color:#3478f6}
#status{min-height:24px;margin:16px 0 0}#status.bad{color:#ff8a80}
footer{display:flex;justify-content:center;gap:28px;padding:16px;border-top:1px solid rgba(255,255,255,.08);font-size:13px}footer a{color:#9fb0bd;text-decoration:none}</style></head><body>
<div class="wrap"><main><div class="mark"><img src="/brand/agentsam-mark-on-dark.svg" width="52" alt=""></div>${body}</main></div>
<footer><a href="/privacy">Privacy</a><a href="/terms">Terms</a><a href="/contact">Contact</a></footer>
<script>${script}</script></body></html>`, {
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' },
  });
}

const POST = `const status=document.getElementById('status');
const COPY={invalid_code:'That code is not correct. Check the latest email and try again.',code_expired_or_invalid:'That code has expired. Send a new one.',too_many_attempts:'Too many attempts. Send a new code.',too_many_requests:'You have requested several codes. Wait an hour, then try again.',invitation_expired_or_invalid:'This invitation has expired or was already used. Ask for a new one.',invitation_for_another_email:'This invitation was sent to a different email address. Sign in with that address to accept it.',invitation_revoked:'This invitation is no longer valid. Ask the account owner for a new one.'};
async function post(path,body){try{const r=await fetch(path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body||{})});return await r.json()}catch{return{ok:false}}}
const fail=(d)=>{status.className='bad';status.textContent=COPY[d.error]||'We could not complete that just now. Try again in a moment.'};
const say=(t)=>{status.className='';status.textContent=t};`;

function verifyPage({ email, verified, sent, next, security }) {
  if (verified) {
    return page({
      title: 'Email address verified',
      body: `<h1>Email address verified</h1><p><strong>${esc(email)}</strong> is confirmed. You have full access to your account.</p>
<a class="primary" href="${esc(next)}">Go to the dashboard</a><a class="link" href="${esc(security)}">Set up two-factor authentication and backup codes</a><a class="link" href="/auth/onboarding">Setup and email preferences</a>`,
    });
  }
  return page({
    title: 'Confirm your email',
    body: `<h1>Confirm your email</h1>
<p>${sent ? 'We sent a 6-digit code to' : 'We will send a 6-digit code to'} <strong>${esc(email)}</strong>.</p>
<form id="entry"${sent ? '' : ' hidden'}><input id="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="000000" aria-label="6-digit code" required><button class="primary" id="confirm">Verify email</button></form>
<button class="${sent ? 'link' : 'primary'}" id="send" type="button">${sent ? 'Send a new code' : 'Send code'}</button>
<a class="link" href="/auth/onboarding">Setup and email preferences</a><p id="status" role="status"></p>`,
    script: `${POST}
const send=document.getElementById('send'),entry=document.getElementById('entry'),code=document.getElementById('code'),confirm=document.getElementById('confirm');
send.onclick=async()=>{send.disabled=true;const d=await post('/api/account/verify-email/request');send.disabled=false;
if(!d.ok)return fail(d);if(d.verified)return location.reload();entry.hidden=false;send.className='link';send.textContent='Send a new code';code.focus();say('Code sent. It expires in 15 minutes.')};
entry.onsubmit=async(e)=>{e.preventDefault();confirm.disabled=true;const d=await post('/api/account/verify-email/confirm',{code:code.value});confirm.disabled=false;d.ok?location.reload():fail(d)};`,
  });
}

function invitePage({ email, dashboard }) {
  return page({
    title: 'Accept your invitation',
    body: `<h1>You’re invited</h1><p>Join the team as <strong>${esc(email)}</strong>. You get access only after you accept.</p>
<button class="primary" id="accept" type="button">Accept invitation</button><a class="link" href="${esc(dashboard)}">Not now</a><p id="status" role="status"></p>`,
    script: `${POST}
const accept=document.getElementById('accept');
accept.onclick=async()=>{accept.disabled=true;const d=await post('/api/account/invitations/accept',{token:new URLSearchParams(location.search).get('token')});
if(!d.ok){accept.disabled=false;return fail(d)}say('You have joined the team.');accept.textContent='Go to the dashboard';accept.disabled=false;accept.onclick=()=>location.assign(${JSON.stringify(dashboard).replace(/</g, '\\u003c')})};`,
  });
}

function onboardingPage() {
  return page({
    title: 'Your account setup',
    body: '<h1>Your account setup</h1><p>Continue your setup or change whether you receive occasional setup reminders.</p><p id="checkpoint" role="status"></p><a class="link" href="/auth/verify-email">Verify your email</a><label class="reminders"><input id="reminders" type="checkbox"> Email me up to two setup reminders if I have not finished.</label><button class="primary" id="save" type="button" disabled>Save reminder preference</button><p id="status" role="status"></p>',
    script: `${POST}
const reminders=document.getElementById('reminders'),checkpoint=document.getElementById('checkpoint'),save=document.getElementById('save');
fetch('/api/account/onboarding').then(r=>r.json()).then(d=>{if(!d.ok)throw Error('Unable to load setup');reminders.checked=d.remindersOptIn===true;checkpoint.textContent=d.complete?'Required setup complete.':d.next==='verify_email'?'Verify your email to continue.':'An active account membership is required.';save.disabled=false;}).catch(()=>{checkpoint.textContent='Unable to load setup. Try refreshing.'});
save.onclick=async()=>{save.disabled=true;try{const d=await post('/api/account/onboarding',{reminders:reminders.checked});d.ok?say('Preference saved.'):fail(d)}finally{save.disabled=false}};`,
  });
}

/** Returns null when the path is not a lifecycle route. */
export async function handleLifecycleRequest(request, { identity, adapter, db, secret, sendEmail, onProgress, context, appPaths = {}, loginPath }) {
  const url = new URL(request.url);
  const path = url.pathname;
  const invitation = path.match(/^\/api\/account\/invitations\/(invite_[a-f0-9]+)$/);
  if (!LIFECYCLE_PATHS.includes(path) && !invitation) return null;
  const isPage = path.startsWith('/auth/');
  const session = await identity.sessionFromRequest(request);
  if (!session) {
    return isPage
      ? Response.redirect(`${url.origin}${loginPath}?next=${encodeURIComponent(path + url.search)}`, 302)
      : json({ ok: false, error: 'session_required' }, 401);
  }
  if (isPage) {
    const dashboard = appPaths.dashboard || '/';
    if (path === '/auth/onboarding') return onboardingPage();
    if (path === '/auth/invite') return invitePage({ email: session.user.email, dashboard });
    const row = await db?.prepare('SELECT is_verified FROM auth_users WHERE id = ?').bind(session.user.id).first();
    return verifyPage({
      email: session.user.email, verified: row?.is_verified === 1, sent: url.searchParams.get('sent') === '1',
      next: safePath(url.searchParams.get('next'), dashboard), security: appPaths.security || dashboard,
    });
  }
  if (!db?.batch || !secret || !sendEmail) return json({ ok: false, error: 'lifecycle_not_configured' }, 503);

  const post = request.method === 'POST';
  if (post || request.method === 'DELETE') {
    const origin = request.headers.get('origin');
    if (origin && origin !== url.origin && !identity.isNativeSessionRequest(request)) return json({ ok: false, error: 'origin_not_allowed' }, 403);
    if (post && !String(request.headers.get('content-type')).startsWith('application/json')) return json({ ok: false, error: 'json_required' }, 415);
  }
  const lifecycle = createAccountLifecycle({ db, secret, sendEmail, onProgress, context });
  const userId = session.user.id;
  const body = post ? await request.json().catch(() => ({})) : {};
  let result;
  try {
    const team = { actorId: userId, accountId: session.session?.account_id || session.user.default_account_id || null };
    if ((path === '/api/account/invitations' || invitation) && !team.accountId) return json({ ok: false, error: 'account_required' }, 403);
    if (path === '/api/account/onboarding' && request.method === 'GET') result = await lifecycle.onboardingState(userId);
    else if (path === '/api/account/invitations' && request.method === 'GET') result = await lifecycle.listTeam(team);
    else if (invitation && request.method === 'DELETE') result = await lifecycle.revokeInvitation({ ...team, invitationId: invitation[1] });
    else if (!post) return json({ ok: false, error: 'method_not_allowed' }, 405);
    else if (path === '/api/account/onboarding') result = await lifecycle.setOnboardingReminders(userId, body.reminders);
    else if (path === '/api/account/verify-email/request') result = await lifecycle.requestEmailVerification(userId);
    else if (path === '/api/account/verify-email/confirm') result = await lifecycle.confirmEmail(userId, body.code);
    else if (path === '/api/account/invitations/accept') result = await lifecycle.acceptInvitation({ userId, token: body.token });
    else if (path === '/api/account/two-factor/request') result = await lifecycle.startTwoFactor(userId);
    else if (path === '/api/account/two-factor/confirm') result = await lifecycle.confirmTwoFactor(userId, body.code);
    else if (path === '/api/account/two-factor/disable') {
      // A stolen session alone must not be able to remove the second step.
      const user = await adapter?.findUserById(userId);
      const valid = user?.password_hash && user.password_hash !== 'oauth'
        && await verifyPassword(String(body.current_password || ''), user.salt, user.password_hash);
      result = valid ? await lifecycle.disableTwoFactor(userId) : { ok: false, error: 'current_password_invalid', status: 403 };
    } else if (path === '/api/account/invitations') {
      result = await lifecycle.createInvitation({
        ...team, email: body.email, role: body.role, teamId: body.team_id,
      });
    } else return json({ ok: false, error: 'method_not_allowed' }, 405);
  } catch (error) {
    console.error('[identity] lifecycle_failed', String(error?.message || error).slice(0, 160));
    return json({ ok: false, error: 'service_unavailable' }, 503);
  }
  const { status, ...payload } = result;
  return json(payload, status || 200);
}
