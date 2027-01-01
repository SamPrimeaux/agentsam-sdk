import { createAccountLifecycle } from './account-lifecycle.js';

export const LIFECYCLE_PATHS = Object.freeze([
  '/api/account/verify-email/request', '/api/account/verify-email/confirm',
  '/api/account/invitations', '/api/account/invitations/accept', '/api/account/onboarding',
  '/auth/verify-email', '/auth/invite', '/auth/onboarding',
]);

const json = (body, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'private, no-store' } });

function page(title, intro, fields, script) {
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0d1b22;font-family:system-ui,sans-serif;color:#e9f2f5}
main{width:min(420px,calc(100% - 48px));padding:32px 28px;border:1px solid #24414e;border-top:4px solid #82BDCF;border-radius:14px;background:#112632}
h1{font-size:24px;margin:0 0 10px}p{line-height:1.6;color:#b9ccd4}
input{width:100%;box-sizing:border-box;padding:14px;font-size:22px;letter-spacing:6px;text-align:center;border-radius:8px;border:1px solid #35586a;background:#0d1b22;color:#fff}
button{width:100%;margin-top:14px;padding:14px;border:0;border-radius:8px;background:#82BDCF;color:#102635;font-weight:700;font-size:15px;cursor:pointer}
a{color:#82BDCF}#status{min-height:24px}</style></head><body><main>
<img src="/brand/agentsam-mark-on-dark.svg" width="46" alt=""><h1>${title}</h1><p>${intro}</p>${fields}<p id="status" role="status"></p></main>
<script>const status=document.getElementById('status');
async function post(path,body){const r=await fetch(path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body||{})});return r.json().catch(()=>({ok:false}))}
const say=(d,good)=>{status.textContent=d.ok?good:String(d.error||'Something went wrong').replace(/_/g,' ')};
${script}</script></body></html>`, {
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' },
  });
}

const verifyPage = () => page('Verify your email', 'Send a code to your email address, then enter it here.',
  '<input id="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" aria-label="Verification code"><button id="confirm">Verify</button><button id="send">Email me a code</button><p><a href="/auth/onboarding">Setup and email preferences</a></p>',
  `send.onclick=async()=>{const d=await post('/api/account/verify-email/request');say(d,d.verified?'Your email is already verified.':'Check your email for the code.')};
confirm.onclick=async()=>say(await post('/api/account/verify-email/confirm',{code:code.value}),'Your email is verified.');`);

const onboardingPage = () => page('Your account setup', 'Continue your setup or change whether you receive occasional setup reminders.',
  '<p id="checkpoint" role="status"></p><a href="/auth/verify-email">Verify your email</a><label style="display:block;margin-top:20px"><input id="reminders" type="checkbox" style="width:auto;margin-right:8px"> Email me up to two setup reminders if I have not finished.</label><button id="save">Save reminder preference</button>',
  `const reminders=document.getElementById('reminders'),checkpoint=document.getElementById('checkpoint'), save=document.getElementById('save');
  save.disabled=true;
  fetch('/api/account/onboarding').then(r=>r.json()).then(d=>{if(!d.ok)throw Error('Unable to load setup');reminders.checked=d.remindersOptIn===true;checkpoint.textContent=d.complete?'Required setup complete.':d.next==='verify_email'?'Verify your email to continue.':'An active account membership is required.';save.disabled=false;}).catch(()=>{checkpoint.textContent='Unable to load setup. Try refreshing.'});
  save.onclick=async()=>{save.disabled=true;try{say(await post('/api/account/onboarding',{reminders:reminders.checked}),'Preference saved.')}catch{status.textContent='Unable to save preference.'}finally{save.disabled=false}};`);

const invitePage = () => page('Accept your invitation', 'You are accepting with the account you are signed in to.',
  '<button id="accept">Accept invitation</button>',
  `accept.onclick=async()=>say(await post('/api/account/invitations/accept',{token:new URLSearchParams(location.search).get('token')}),'You have joined the account.');`);

/** Returns null when the path is not a lifecycle route. */
export async function handleLifecycleRequest(request, { identity, db, secret, sendEmail, onProgress, loginPath }) {
  const url = new URL(request.url);
  const path = url.pathname;
  if (!LIFECYCLE_PATHS.includes(path)) return null;
  const isPage = path.startsWith('/auth/');
  const session = await identity.sessionFromRequest(request);
  if (!session) {
    return isPage
      ? Response.redirect(`${url.origin}${loginPath}?next=${encodeURIComponent(path + url.search)}`, 302)
      : json({ ok: false, error: 'session_required' }, 401);
  }
  if (isPage) return path === '/auth/invite' ? invitePage() : path === '/auth/onboarding' ? onboardingPage() : verifyPage();
  if (!db?.batch || !secret || !sendEmail) return json({ ok: false, error: 'lifecycle_not_configured' }, 503);

  const post = request.method === 'POST';
  if (post) {
    const origin = request.headers.get('origin');
    if (origin && origin !== url.origin && !identity.isNativeSessionRequest(request)) return json({ ok: false, error: 'origin_not_allowed' }, 403);
    if (!String(request.headers.get('content-type')).startsWith('application/json')) return json({ ok: false, error: 'json_required' }, 415);
  }
  const lifecycle = createAccountLifecycle({ db, secret, sendEmail, onProgress });
  const userId = session.user.id;
  const body = post ? await request.json().catch(() => ({})) : {};
  let result;
  try {
    if (path === '/api/account/onboarding' && request.method === 'GET') result = await lifecycle.onboardingState(userId);
    else if (!post) return json({ ok: false, error: 'method_not_allowed' }, 405);
    else if (path === '/api/account/onboarding') result = await lifecycle.setOnboardingReminders(userId, body.reminders);
    else if (path === '/api/account/verify-email/request') result = await lifecycle.requestEmailVerification(userId);
    else if (path === '/api/account/verify-email/confirm') result = await lifecycle.confirmEmail(userId, body.code);
    else if (path === '/api/account/invitations/accept') result = await lifecycle.acceptInvitation({ userId, token: body.token });
    else if (path === '/api/account/invitations') {
      result = await lifecycle.createInvitation({
        actorId: userId, accountId: session.session?.account_id || session.user.default_account_id || null,
        email: body.email, role: body.role, teamId: body.team_id,
      });
    } else return json({ ok: false, error: 'method_not_allowed' }, 405);
  } catch (error) {
    console.error('[identity] lifecycle_failed', String(error?.message || error).slice(0, 160));
    return json({ ok: false, error: 'service_unavailable' }, 503);
  }
  const { status, ...payload } = result;
  return json(payload, status || 200);
}
