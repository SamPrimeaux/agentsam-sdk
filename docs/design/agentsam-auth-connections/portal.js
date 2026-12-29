'use strict';
// This package is a UI prototype, not an authentication provider.
// Every operation below is intentionally local/demo only. No real secrets are sent or persisted.
const $=s=>document.querySelector(s);
const icons={
 key:'<path d="M14 7a5 5 0 1 0-5 5l-7 7v3h3l2-2h3v-3l2-2a5 5 0 0 0 2-8Z"/><path d="M17 7h.01"/>',
 monitor:'<rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8m-4-4v4"/>',
 phone:'<rect x="6" y="2" width="12" height="20" rx="2"/><path d="M11 18h2"/>',
 qr:'<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><path d="M14 14h3v3h4m-7 4h3m4-7v7"/>',
 mail:'<rect x="2" y="4" width="20" height="16" rx="2"/><path d="m2 6 10 7L22 6"/>',
 shield:'<path d="M12 2 3 6v6c0 5 4 8 9 10 5-2 9-5 9-10V6l-9-4Z"/><path d="m8 12 3 3 5-5"/>',
 bell:'<path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4"/>',
 cloud:'<path d="M6 18a4 4 0 0 1 0-8 6 6 0 0 1 11-2 5 5 0 0 1 1 10Z"/>',
 google:'<path d="M20 12h-8M20 12a8 8 0 1 1-2.3-5.7M20 12v2"/>',
 github:'<path d="M9 19c-4 1-4-2-6-2m12 5v-4a4 4 0 0 0-1-3c4-.5 7-2 7-6a5 5 0 0 0-1.4-3.5c.3-1 .2-2.2-.2-3.5 0 0-1 0-3.4 1.3a12 12 0 0 0-6 0C7.6 2 6.6 2 6.6 2c-.4 1.3-.5 2.5-.2 3.5A5 5 0 0 0 5 9c0 4 3 5.5 7 6a4 4 0 0 0-1 3v4"/>'
};
const icon=name=>'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+icons[name]+'</svg>';
const goto=route=>{location.hash=route};
const mark='<div class="mark"><img src="assets/agentsam-mark.svg" alt="AgentSam"></div>';
const btn=(title,route,cls='secondary')=>'<a class="'+cls+'" href="#'+route+'">'+title+'</a>';
const button=(title,cls='primary',id='')=>'<button class="'+cls+'" type="submit" '+(id?'id="'+id+'"':'')+'>'+title+'</button>';
const field=(label,type,placeholder,auto,id='')=>'<label class="field" '+(id?'for="'+id+'"':'')+'><span>'+label+'</span><input '+(id?'id="'+id+'"':'')+' type="'+type+'" placeholder="'+placeholder+'" autocomplete="'+auto+'" required></label>';
const footer=(text,route,label)=>'<p class="bottom">'+text+' <a href="#'+route+'">'+label+'</a></p>';
const form=(body,action)=>'<form class="form" data-action="'+action+'">'+body+'<div class="error" role="alert" aria-live="polite"></div></form>';
const shell=(title,desc,body,wide=false,success=false)=>'<section class="panel '+(wide?'wide':'')+'">'+(success?'<div class="checkmark" aria-hidden="true">✓</div>':mark)+'<div class="heading"><h1>'+title+'</h1><p>'+desc+'</p></div>'+body+'</section>';
const choice=(name,desc,i,route)=>'<a class="choice" href="#'+route+'"><span class="icon-tile">'+icon(i)+'</span><span class="info"><strong>'+name+'</strong><small>'+desc+'</small></span><span class="arrow" aria-hidden="true">›</span></a>';
const device=(name,desc,i,pill='')=>'<div class="device-card"><span class="icon-tile">'+icon(i)+'</span><span class="info"><strong>'+name+'</strong><small>'+desc+'</small></span>'+(pill?'<span class="pill '+(pill==='Verified online'?'online':'')+'">'+pill+'</span>':'')+'</div>';
const providers=()=>'<div class="divider">or continue with</div><div class="providers"><div class="provider-pair"><button class="provider" data-demo="Google sign-in">'+icon('google')+' Google</button><button class="provider" data-demo="GitHub sign-in">'+icon('github')+' GitHub</button></div><button class="provider" data-demo="Cloudflare sign-in">'+icon('cloud')+' Cloudflare</button><a class="provider" href="#passkey">'+icon('key')+' Sign in with a passkey</a></div>';
let demo={verified:false,connected:false,reset:false,phoneVerified:false,permissions:{alerts:true,push:false,email:true}};
let cooldown=0, deadline=0, timer;
const masked='a•••@example.com';
function otp(n,action,submit){
 return form('<label class="field" for="otp"><span>'+n+'-digit '+(n===8?'connection PIN':'verification code')+'</span></label><div class="otp-wrap"><input class="otp" id="otp" aria-label="'+n+' digit code" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="'+n+'" pattern="[0-9]{'+n+'}" required><div class="digits '+(n===8?'eight':'')+'" style="--digits:'+n+'" aria-hidden="true">'+Array.from({length:n},(_,i)=>'<span class="digit '+(!i?'active':'')+'"></span>').join('')+'</div></div>'+button(submit,'primary','verify')+'<div class="resend-row"><span id="expiry">Expires in 10:00</span><button type="button" class="text-action" id="resend">Resend code</button></div>',action);
}
function codePage(title,desc,n,action,submit,back,other=''){
 return shell(title,desc,'<div class="notice">Preview code: <strong>'+(n===8?'1234 5678':'123 456')+'</strong>. No email or message is sent.</div>'+otp(n,action,submit)+other+footer('',''+back,'Back'));
}
const pages={
 signin:()=>shell('Welcome to AgentSam','Sign in to access your work and connected computers.','<div class="notice">Design preview — use fictional credentials only.</div>'+form(field('Email address','email','you@example.com','email')+'<label class="field"><span class="field-row">Password <a href="#recovery">Forgot password?</a></span><input type="password" placeholder="Enter your password" autocomplete="current-password" required></label>'+button('Sign in'),'signin')+providers()+footer('New to AgentSam?','signup','Create account')+'<p class="bottom"><a href="#backup">Use a backup code</a></p>'),
 signup:()=>shell('Create your account','One AgentSam account for your web, desktop and mobile devices.','<div class="notice">Design preview — use fictional credentials only.</div>'+form(field('Name','text','Your name','name')+field('Email address','email','you@example.com','email')+field('Password','password','Create a password','new-password')+button('Create account'),'signup')+footer('Already have an account?','signin','Sign in')),
 verify:()=>codePage('Confirm it’s you','Enter the code sent to '+masked+'.',6,'verify','Verify and continue','signin','<div class="button-stack" style="margin-top:14px">'+btn('Use a passkey instead','passkey')+'</div>'),
 'verify-email':()=>codePage('Verify your email','Enter the code sent to '+masked+'.',6,'verify','Verify email','signup'),
 passkey:()=>shell('Sign in with a passkey','Use Touch ID, Face ID or your device’s supported security method.','<div class="notice">Preview only. The coding agent must wire the real WebAuthn challenge or native authorization.</div><div class="button-stack"><button class="primary" data-demo="Passkey authentication">'+icon('key')+' Continue with passkey</button>'+btn('Use an email code','verify')+'</div>'+footer('','signin','Back to sign in')),
 recovery:()=>shell('Reset your password','Enter your account email. If it is eligible, a recovery code will be sent.',form(field('Account email','email','you@example.com','email')+button('Send reset code'),'recovery')+footer('','signin','Back to sign in')),
 'reset-code':()=>codePage('Check your email','Use the verification code to continue resetting your password.',6,'reset-code','Verify recovery code','recovery'),
 'new-password':()=>shell('Choose a new password','Create a new password for your AgentSam account.',form(field('New password','password','New password','new-password','new-password')+field('Confirm password','password','Repeat password','new-password','confirm-password')+button('Reset password'),'new-password')+footer('','signin','Cancel')),
 'reset-done':()=>shell('Password updated','The preview recovery journey is complete.',btn('Return to sign in','signin','primary'),false,true),
 backup:()=>shell('Use a backup code','Enter your account email and one of your saved recovery codes.',form(field('Email address','email','you@example.com','email')+field('Backup code','text','XXXX-XXXX-XXXX','off')+button('Continue'),'backup')+footer('','signin','Back to sign in')),
 welcome:()=>shell('Set up AgentSam','Choose what you want to do on this device.',choice('Set up this computer','Installable desktop runtime and local work.','monitor','desktop')+choice('Connect to a computer','Access an already enrolled computer from this browser or phone.','phone','connect')+choice('Manage your account','Security methods, devices and notifications.','shield','account')),
 desktop:()=>shell('Set up this computer','Open AgentSam.app to initialize its bundled runtime. No terminal commands required.',device('This computer','Desktop installation · preview','monitor','Not verified')+'<div class="steps"><div class="step"><b>1</b>Open the installed AgentSam application.</div><div class="step"><b>2</b>Sign in and authorize the runtime.</div><div class="step"><b>3</b>Verify the computer’s connection.</div></div><div class="notice">UI preview cannot launch or verify a native runtime.</div><div class="button-stack"><button class="primary" data-demo="Open AgentSam.app">Open AgentSam.app</button>'+btn('Connect another device','share')+btn('See connected computers','connections')+'</div>'),
 connect:()=>shell('Connect to a computer','Choose how to authorize this phone or browser.',choice('Scan a QR code','Open the camera and scan the code displayed on your computer.','qr','scan')+choice('Use an 8-digit PIN','Enter a code sent to your verified account email.','mail','pin-request')+footer('','connections','Back to connections')),
 'pin-request':()=>shell('Request a connection PIN','Select the computer you want to access.',device('Studio Mac','macOS · example computer','monitor','Verified online')+'<div class="notice">In production, the server resolves the signed-in account and its verified destination. Never type a different recipient here.</div><div class="button-stack">'+btn('Send PIN to '+masked,'pin','primary')+btn('Use a QR code','scan')+'</div>'+footer('','connect','Back')),
 pin:()=>codePage('Enter your connection PIN','Confirm the request to connect this device to Studio Mac.',8,'pin','Continue','connect','<p class="bottom"><a href="#scan">Use QR code instead</a></p>'),
 share:()=>shell('Connect another device','Scan this code from your phone to connect it to this computer.','<div class="qr"><img src="assets/preview-qr.svg" alt="Illustrative QR code — not a live connection"></div><p class="fine center">Preview QR · not a live connection</p>'+device('Studio Mac','Desktop host · preview','monitor')+'<div class="button-stack">'+btn('Use an email PIN instead','pin-request')+btn('Preview phone confirmation','confirm','primary')+'</div>'+footer('','connections','Cancel')),
 scan:()=>shell('Scan your computer’s QR code','On your computer, open AgentSam → Settings → Connections → Connect another device.','<div class="notice">Use your phone’s camera to scan a live AgentSam QR code. This preview does not request camera access.</div><div class="button-stack"><button class="primary" data-demo="QR camera scanning">'+icon('qr')+' Open camera</button>'+btn('Preview phone confirmation','confirm')+btn('Enter a PIN instead','pin-request')+'</div>'+footer('','connect','Cancel')),
 confirm:()=>shell('Allow this connection?','Review the computer and what this device will be able to access.',device('Studio Mac','macOS · example computer','monitor','Verified online')+device('This browser','Controller · current device','phone')+'<div class="notice"><strong>Requested access</strong><br>View runtime status and use authorized AgentSam capabilities. Sensitive actions remain subject to your account policy.</div><div class="button-stack"><button class="primary" id="confirm-connect">Confirm connection</button>'+btn('Deny request','connections')+'</div>'),
 success:()=>shell('Connection confirmed','In this UI preview, your device is now linked to Studio Mac.',device('Studio Mac','Connected · simulated status','monitor','Preview')+btn('View connections','connections','primary'),false,true),
 connections:()=>shell('Connections','Manage computers you can access and devices authorized to connect.', '<div class="section-title">Available computers</div>'+device('Studio Mac','macOS · example computer','monitor','Verified online')+device('Linux workstation','Linux · example computer','monitor','Offline')+'<div class="button-stack">'+btn('Connect to a computer','connect','primary')+btn('Connect another device to this computer','share')+'</div><div class="section-title">This device</div>'+device('Current browser',demo.connected?'Linked in this preview':'Not connected yet','phone',demo.connected?'Preview linked':'')+(demo.connected?'<button class="secondary" id="disconnect">Remove access</button>':'')+footer('','account','Account settings'),true),
 account:()=>shell('Your account','Manage your identity, security and communication preferences.',choice('Security','Passkeys, recovery and active sessions.','shield','security')+choice('Connections','Computers, devices and authorized access.','monitor','connections')+choice('Notifications','Email, device alerts and communication settings.','bell','notifications')+choice('Install AgentSam','Set up the desktop or mobile experience.','phone','welcome')+footer('','signin','Sign out of preview'),true),
 security:()=>shell('Security','Choose how you sign in and confirm sensitive actions.','<div class="section-title">Sign-in methods</div>'+choice('Passkeys','Use your device’s supported security method.','key','passkey')+choice('Verified email','Confirm your account email.','mail','verify-email')+choice('Recovery codes','Use a backup code.','shield','backup')+'<div class="section-title">Active sessions</div>'+device('This browser','Current preview session','monitor','Current')+footer('','account','Back to account'),true),
 notifications:()=>shell('Notifications','Choose where to receive account alerts and AgentSam activity.','<div class="section-title">Contact details</div>'+device(masked,'Example login email · verified destination is server-owned','mail')+'<div class="button-stack">'+btn('Verify an email address','verify-email')+'</div><div class="section-title">Channels</div>'+[['email','Email alerts','Account and activity messages'],['push','Device alerts','Browser and PWA notifications'],['alerts','Security activity','Important account changes']].map(([k,t,d])=>'<label class="setting-row"><span class="info"><strong>'+t+'</strong><small>'+d+'</small></span><input type="checkbox" class="toggle" data-pref="'+k+'" '+(demo.permissions[k]?'checked':'')+'></label>').join('')+'<p class="fine">Preferences change locally in this preview only.</p>'+footer('','account','Back to account'),true)
};
const names={'Sign in & account':[['signin','Sign in'],['signup','Create account'],['verify','Login verification'],['verify-email','Email verification'],['passkey','Passkey'],['recovery','Password recovery'],['reset-code','Recovery code'],['new-password','New password'],['reset-done','Recovery complete'],['backup','Backup code']],'Setup & pairing':[['welcome','Choose setup'],['desktop','Desktop onboarding'],['connect','Connect a computer'],['pin-request','Request email PIN'],['pin','Enter 8-digit PIN'],['share','Desktop QR code'],['scan','Phone QR scanning'],['confirm','Confirm connection'],['success','Connection confirmed']],'Settings':[['account','Account'],['connections','Connections'],['security','Security'],['notifications','Notifications']]};
const nav=$('#screens');nav.innerHTML=Object.entries(names).map(([g,items])=>'<h3>'+g+'</h3>'+items.map(([r,t])=>'<a href="#'+r+'">'+t+'</a>').join('')).join('');
function closeMenu(){nav.hidden=true;$('#explore').setAttribute('aria-expanded','false')}
$('#explore').onclick=()=>{nav.hidden=!nav.hidden;$('#explore').setAttribute('aria-expanded',String(!nav.hidden))};
function dialog(title,body){$('#dialog-content').innerHTML='<h2>'+title+'</h2>'+body;$('#dialog').showModal()}
$('#close-dialog').onclick=()=>$('#dialog').close();
let installPrompt=null;
window.addEventListener('beforeinstallprompt',e=>{e.preventDefault();installPrompt=e;$('#install').hidden=false});
window.addEventListener('appinstalled',()=>{$('#install').hidden=true;installPrompt=null});
$('#install').onclick=async()=>{if(installPrompt){await installPrompt.prompt();installPrompt=null;$('#install').hidden=true}};
$('#install-help').onclick=()=>dialog('Install AgentSam on your phone','<p>On iPhone or iPad, open the hosted UI in Safari, use Share, then Add to Home Screen. On Android, open the browser menu and choose Install app or Add to Home screen when offered.</p><p>This installs the UI preview only. It does not install a desktop runtime. Serve the files over HTTPS or localhost to enable PWA features.</p>');
function tick(){const time=Date.now();const e=$('#expiry'),r=$('#resend');if(!e||!r)return;const left=Math.max(0,Math.ceil((deadline-time)/1000));e.textContent=left?'Expires in '+Math.floor(left/60)+':'+String(left%60).padStart(2,'0'):'Code expired';const wait=Math.max(0,Math.ceil((cooldown-time)/1000));r.disabled=wait>0;r.textContent=wait?'Resend in '+wait+'s':'Resend code';const verify=$('#verify');if(verify)verify.disabled=left===0;}
function render(){
 const route=location.hash.slice(1),r=Object.hasOwn(pages,route)?route:'signin';
 clearInterval(timer);closeMenu();$('#main').innerHTML=pages[r]();document.title='AgentSam — '+$('#main h1').textContent;
 nav.querySelectorAll('a').forEach(a=>a.getAttribute('href')==='#'+r?a.setAttribute('aria-current','page'):a.removeAttribute('aria-current'));
 const o=$('#otp');if(o){deadline=Date.now()+600000;cooldown=Date.now()+30000;const n=Number(o.maxLength);
   const paint=()=>{o.value=o.value.replace(/\D/g,'').slice(0,n);document.querySelectorAll('.digit').forEach((d,i)=>{d.textContent=o.value[i]||'';d.classList.toggle('filled',i<o.value.length);d.classList.toggle('active',i===Math.min(o.value.length,n-1))})};
   o.addEventListener('input',paint);o.addEventListener('paste',e=>{e.preventDefault();o.value=(e.clipboardData?.getData('text')||'').replace(/\D/g,'').slice(0,n);paint()});
   $('#resend').onclick=()=>{cooldown=Date.now()+30000;deadline=Date.now()+600000;o.value='';paint();$('.error').textContent='Preview code renewed. No message was sent.';tick();o.focus()};tick();timer=setInterval(tick,1000);
 }
 $('#main').focus({preventScroll:true});
}
document.addEventListener('submit',e=>{
 const f=e.target;if(!f.matches('form[data-action]'))return;e.preventDefault();const a=f.dataset.action;const error=f.querySelector('.error');
 if(['verify','reset-code','pin'].includes(a)){if(Date.now()>=deadline){error.textContent='This code has expired. Request a new code.';return}const expected=a==='pin'?'12345678':'123456';if($('#otp').value!==expected){error.textContent='That code doesn’t match the preview code. Try again.';return}}
 if(a==='new-password'&&$('#new-password').value!==$('#confirm-password').value){error.textContent='Passwords do not match.';return}
 // Never read/store account passwords or transmit real codes. Demo transition only.
 const next={signin:'verify',signup:'verify-email',verify:'welcome',recovery:'reset-code','reset-code':'new-password','new-password':'reset-done',backup:'welcome',pin:'confirm'};
 f.reset();goto(next[a]||'signin');
});
document.addEventListener('click',e=>{
 const t=e.target.closest('[data-demo]');if(t)dialog(t.dataset.demo,'<p>This action is deliberately not connected to a production service. The integration agent must connect the verified SDK flow. No credentials or permissions have been requested.</p>');
 if(e.target.closest('#confirm-connect')){demo.connected=true;goto('success')}
 if(e.target.closest('#disconnect')){demo.connected=false;render()}
 if(!nav.contains(e.target)&&!e.target.closest('#explore')&&!nav.hidden)closeMenu();
});
document.addEventListener('change',e=>{if(e.target.matches('[data-pref]'))demo.permissions[e.target.dataset.pref]=e.target.checked});
document.addEventListener('keydown',e=>{if(e.key==='Escape')closeMenu()});
window.addEventListener('hashchange',render);
if('serviceWorker' in navigator && (location.protocol==='https:'||location.hostname==='localhost'||location.hostname==='127.0.0.1'))navigator.serviceWorker.register('sw.js').catch(()=>{});
render();
