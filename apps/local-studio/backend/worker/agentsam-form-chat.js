// The public chat is a read-only projection of merchant-approved form FAQs.
// Browsers answer locally, without credentials, model calls, or message storage.
const escape = value => value.replace(/[&<>"']/g, ch => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[ch]);
const defaultName = 'Help center';
const defaultGreeting = 'Hi! Choose a common question below or type your own.';

export function normalizeFormChat(value) {
  if (value === undefined) return;
  if (!value || typeof value !== 'object' || Array.isArray(value) || typeof value.enabled !== 'boolean') throw Error('chat_invalid');
  const title = boundedText(value.title ?? '', 70) || defaultName;
  const greeting = boundedText(value.greeting ?? '', 300) || defaultGreeting;
  if (!Array.isArray(value.questions) || value.questions.length > 12) throw Error('chat_invalid');
  const seen = new Set();
  const questions = value.questions.map(item => {
    const question = boundedText(item?.question, 160);
    const answer = boundedText(item?.answer, 1000);
    const key = question.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    if (!key || !answer || seen.has(key)) throw Error('chat_question_invalid');
    seen.add(key);
    return { question, answer };
  });
  if (value.enabled && !questions.length) throw Error('chat_question_required');
  return { enabled:value.enabled, title, greeting, questions };
}

function boundedText(value, max) {
  if (typeof value !== 'string' || value.length > max) throw Error('chat_invalid');
  return value.trim();
}

// Kept in a fixed nonce-bound script. Merchant and visitor text is never JS.
function startFaqChat() {
  const list = document.querySelector('.faq-list');
  const thread = document.querySelector('[role="log"]');
  const form = document.querySelector('#chat-question');
  const input = form.elements.question;
  const tokenize = text => new Set(text.toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
  const normalize = text => [...tokenize(text)].join(' ');
  const options = [...list.querySelectorAll('details')].map(item => {
    const question = item.querySelector('summary').textContent;
    const answer = item.querySelector('p').textContent;
    item.replaceWith(questionButton(question,answer));
    return { question, answer, tokens:tokenize(question), normalized:normalize(question) };
  });
  function questionButton(question,answer) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'faq-choice';
    button.textContent = question;
    button.addEventListener('click', () => addTurn(question, answer));
    return button;
  }
  function bubble(text, side) {
    const row = document.createElement('div');
    row.className = 'message message--' + side;
    if (side === 'support') {
      const avatar = document.createElement('span');
      avatar.className = 'message-avatar';
      avatar.setAttribute('aria-hidden', 'true');
      avatar.textContent = document.querySelector('.assistant-mark')?.textContent || 'H';
      row.append(avatar);
    }
    const p = document.createElement('p');
    p.className = 'bubble bubble--' + side;
    p.textContent = text;
    row.append(p);
    thread.append(row);
    thread.scrollTop = thread.scrollHeight;
    return p;
  }
  function addTurn(question, answer) {
    while (thread.childElementCount > 18) thread.firstElementChild.remove();
    bubble(question, 'visitor');
    return bubble(answer, 'support');
  }
  form.hidden = false;
  form.addEventListener('submit', event => {
    event.preventDefault();
    const question = input.value.trim();
    if (!question) return;
    const normalized = normalize(question);
    const tokens = tokenize(question);
    const exact = options.find(item => item.normalized === normalized);
    const ranked = options.map(item => {
      const shared = [...tokens].filter(word => item.tokens.has(word)).length;
      return { item, score:shared >= 2 ? shared / (tokens.size + item.tokens.size - shared) : 0 };
    }).sort((a,b) => b.score - a.score);
    const suggestion = ranked[0]?.score >= 0.6 && ranked[0].score - (ranked[1]?.score ?? 0) >= 0.15 ? ranked[0].item : null;
    if (exact) addTurn(question, exact.answer);
    else if (suggestion) {
      addTurn(question, 'Did you mean this?').append(questionButton(suggestion.question,suggestion.answer));
      thread.scrollTop = thread.scrollHeight;
    } else addTurn(question, 'I don’t have an approved answer for that. Use the contact form to ask the team.');
    form.reset();
    input.focus();
  });
}

export function renderFormChat({ id, chat, appearance, nonce }) {
  const { background, text, accent, radius } = appearance;
  const mark = Array.from(chat.title.trim())[0]?.toLocaleUpperCase() || 'H';
  const questions = chat.questions.map(entry =>
    '<details><summary>'+escape(entry.question)+'</summary><p>'+escape(entry.answer)+'</p></details>'
  ).join('');
  const contactUrl = '/forms/embed/'+encodeURIComponent(id);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escape(chat.title)}</title><style>
:root{color-scheme:light dark;--assistant-bg:${background};--assistant-fg:${text};--assistant-accent:${accent};--assistant-radius:${radius}px;--assistant-line:color-mix(in srgb,var(--assistant-fg) 13%,transparent);--assistant-surface:color-mix(in srgb,var(--assistant-bg) 94%,var(--assistant-fg) 6%);--assistant-muted:color-mix(in srgb,var(--assistant-fg) 66%,transparent)}
*{box-sizing:border-box}html{min-height:100%;background:var(--assistant-bg);color:var(--assistant-fg);font:14px/1.5 Inter,ui-sans-serif,system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
body{min-height:100dvh;margin:0;padding:clamp(10px,2.5vw,20px);background:var(--assistant-bg);color:var(--assistant-fg)}
button,input,a{font:inherit;color:inherit}button,a{-webkit-tap-highlight-color:transparent}button{cursor:pointer}
.assistant-card{width:min(100%,560px);margin:0 auto;padding:clamp(15px,3vw,22px);border:1px solid var(--assistant-line);border-radius:calc(var(--assistant-radius) + 12px);background:var(--assistant-surface);box-shadow:0 16px 44px color-mix(in srgb,var(--assistant-fg) 9%,transparent)}
.assistant-header{display:flex;align-items:center;gap:12px;padding:1px 0 17px;border-bottom:1px solid var(--assistant-line)}
.assistant-mark{display:grid;flex:0 0 46px;width:46px;height:46px;place-items:center;border-radius:16px;background:var(--assistant-accent);color:#fff;font-size:19px;font-weight:750;letter-spacing:-.04em;box-shadow:0 5px 16px color-mix(in srgb,var(--assistant-accent) 25%,transparent)}
.assistant-heading{min-width:0;flex:1}.assistant-eyebrow{margin:0 0 1px;color:var(--assistant-muted);font-size:9px;font-weight:800;letter-spacing:.16em;text-transform:uppercase}
h1{margin:0;font-size:clamp(16px,3vw,19px);font-weight:720;line-height:1.25;letter-spacing:-.025em;overflow-wrap:anywhere}.assistant-subtitle{margin:3px 0 0;color:var(--assistant-muted);font-size:12px}
.assistant-pill{flex:0 0 auto;padding:5px 9px;border:1px solid var(--assistant-line);border-radius:999px;color:var(--assistant-muted);font-size:10px;font-weight:650;white-space:nowrap}
.conversation{display:flex;min-height:110px;max-height:36dvh;flex-direction:column;gap:10px;overflow:auto;margin:17px 0 16px;padding:13px;border:1px solid var(--assistant-line);border-radius:18px;background:color-mix(in srgb,var(--assistant-bg) 76%,var(--assistant-fg) 4%);scrollbar-gutter:stable;overscroll-behavior:contain}
.message{display:flex;align-items:flex-end;gap:8px;min-width:0}.message--visitor{justify-content:flex-end}.message-avatar{display:grid;flex:0 0 25px;width:25px;height:25px;place-items:center;border-radius:9px;background:color-mix(in srgb,var(--assistant-accent) 16%,var(--assistant-bg));color:var(--assistant-accent);font-size:10px;font-weight:800}
.bubble{max-width:min(88%,430px);margin:0;padding:10px 12px;border:1px solid var(--assistant-line);border-radius:15px;background:var(--assistant-surface);white-space:pre-wrap;overflow-wrap:anywhere}.bubble--support{border-bottom-left-radius:5px}.bubble--visitor{border-color:color-mix(in srgb,var(--assistant-accent) 25%,transparent);border-bottom-right-radius:5px;background:color-mix(in srgb,var(--assistant-accent) 13%,var(--assistant-bg))}
.bubble button{display:block;margin:9px 0 0;padding:8px 10px;border:1px solid color-mix(in srgb,var(--assistant-accent) 40%,transparent);border-radius:10px;background:transparent;color:var(--assistant-accent);font-weight:650;text-align:left}
.faq-heading{margin:0 0 8px;color:var(--assistant-muted);font-size:10px;font-weight:800;letter-spacing:.12em;text-transform:uppercase}.faq-list{display:flex;flex-wrap:wrap;gap:7px;margin:0 0 15px}.faq-choice,.faq-list details{min-height:38px;padding:8px 11px;border:1px solid var(--assistant-line);border-radius:999px;background:transparent;color:var(--assistant-fg);font-size:12px;font-weight:600;line-height:1.3;text-align:left;transition:background .16s,border-color .16s,transform .16s}.faq-choice:hover,.faq-list details:hover{border-color:color-mix(in srgb,var(--assistant-accent) 55%,var(--assistant-line));background:color-mix(in srgb,var(--assistant-accent) 9%,transparent)}.faq-choice:active{transform:translateY(1px)}.faq-list details p{margin:7px 0 2px;color:var(--assistant-muted);font-weight:400}
#chat-question:not([hidden]){display:grid;grid-template-columns:minmax(0,1fr) 44px;gap:8px;margin:0 0 14px}.sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
#chat-question input{width:100%;min-width:0;min-height:44px;padding:10px 13px;border:1px solid var(--assistant-line);border-radius:13px;background:var(--assistant-bg);outline:none}#chat-question input::placeholder{color:var(--assistant-muted)}#chat-question input:focus{border-color:var(--assistant-accent);box-shadow:0 0 0 3px color-mix(in srgb,var(--assistant-accent) 16%,transparent)}#chat-question button{display:grid;width:44px;height:44px;place-items:center;border:0;border-radius:13px;background:var(--assistant-accent);color:#fff;box-shadow:0 5px 14px color-mix(in srgb,var(--assistant-accent) 22%,transparent)}#chat-question button:hover{filter:brightness(1.06)}#chat-question button svg{width:18px;height:18px}
.assistant-handoff{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-top:2px;padding:12px 13px;border:1px solid var(--assistant-line);border-radius:15px;background:color-mix(in srgb,var(--assistant-bg) 84%,var(--assistant-fg) 3%)}.handoff-copy{min-width:0}.handoff-copy strong{display:block;font-size:12px}.handoff-copy span{display:block;margin-top:2px;color:var(--assistant-muted);font-size:11px}.assistant-handoff a{flex:0 0 auto;padding:8px 10px;border-radius:10px;background:color-mix(in srgb,var(--assistant-accent) 12%,transparent);color:var(--assistant-accent);font-size:11px;font-weight:750;text-decoration:none;white-space:nowrap}.assistant-handoff a:hover{text-decoration:underline;text-underline-offset:3px}
.assistant-footnote{margin:12px 2px 0;color:var(--assistant-muted);font-size:10px;line-height:1.45;text-align:center}
:focus-visible{outline:2px solid var(--assistant-accent);outline-offset:3px}button:focus:not(:focus-visible),a:focus:not(:focus-visible){outline:none}
@media(max-width:420px){body{padding:8px}.assistant-card{padding:13px;border-radius:18px}.assistant-pill{display:none}.conversation{max-height:32dvh;padding:10px}.assistant-handoff{align-items:flex-start;flex-direction:column}.assistant-handoff a{width:100%;text-align:center}}
@media(prefers-reduced-motion:reduce){*,*::before,*::after{scroll-behavior:auto!important;transition:none!important}}
</style></head><body><main class="assistant-card">
<header class="assistant-header"><span class="assistant-mark" aria-hidden="true">${escape(mark)}</span><div class="assistant-heading"><p class="assistant-eyebrow">HELP CENTER</p><h1>${escape(chat.title)}</h1><p class="assistant-subtitle">Quick answers, right here.</p></div><span class="assistant-pill">Site help</span></header>
<div class="conversation" role="log" aria-label="Conversation" aria-live="polite"><div class="message message--support"><span class="message-avatar" aria-hidden="true">${escape(mark)}</span><p class="bubble bubble--support">${escape(chat.greeting)}</p></div></div>
<p class="faq-heading">Popular questions</p><div class="faq-list" aria-label="Common questions">${questions}</div>
<form id="chat-question" hidden><label class="sr-only" for="question">Ask a question</label><input id="question" name="question" required maxlength="240" autocomplete="off" placeholder="Ask a question…"><button type="submit" aria-label="Send question"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 2 11 13"/><path d="m22 2-7 20-4-9-9-4Z"/></svg></button></form>
<section class="assistant-handoff" aria-label="Contact the team"><div class="handoff-copy"><strong>Still need a hand?</strong><span>Send a message to the team.</span></div><a href="${escape(contactUrl)}">Contact the team <span aria-hidden="true">→</span></a></section>
<p class="assistant-footnote">Answers come from this website’s approved help content. Questions you type stay in this browser.</p>
</main><script nonce="${nonce}">(${startFaqChat.toString()})();</script></body></html>`;
}
