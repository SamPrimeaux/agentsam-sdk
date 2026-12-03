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
    button.textContent = question;
    button.addEventListener('click', () => addTurn(question, answer));
    return button;
  }
  function bubble(text, side) {
    const p = document.createElement('p');
    p.className = 'bubble ' + side;
    p.textContent = text;
    thread.append(p);
    thread.scrollTop = thread.scrollHeight;
    return p;
  }
  function addTurn(question, answer) {
    while (thread.childElementCount > 18) thread.firstElementChild.remove();
    bubble(question, 'visitor');
    bubble(answer, 'support');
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
      addTurn(question, 'Did you mean this?');
      thread.lastElementChild.append(questionButton(suggestion.question,suggestion.answer));
      thread.scrollTop = thread.scrollHeight;
    } else addTurn(question, 'I don’t have an approved answer for that. Use the contact form to ask the team.');
    form.reset();
    input.focus();
  });
}

export function renderFormChat({ id, chat, appearance, nonce }) {
  const { background, text, accent, radius } = appearance;
  const questions = chat.questions.map(entry =>
    '<details><summary>'+escape(entry.question)+'</summary><p>'+escape(entry.answer)+'</p></details>'
  ).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escape(chat.title)}</title><style>
*{box-sizing:border-box}html{background:${background};color:${text};font:15px/1.5 system-ui,sans-serif}
body{margin:0;padding:clamp(14px,3vw,24px)}main{max-width:570px;margin:auto}
h1{margin:0 0 4px;font-size:1.55rem;letter-spacing:-.03em}p{overflow-wrap:anywhere}
.subtitle{opacity:.8;margin:0 0 15px;font-size:.9rem}
.bubble{max-width:88%;margin:.38rem 0;padding:.55rem .75rem;border-radius:${radius}px;background:color-mix(in srgb,currentColor 9%,transparent);white-space:pre-wrap}
.bubble button{display:block;margin-top:6px}
.visitor{margin-left:auto;background:color-mix(in srgb,${accent} 16%,transparent)}
[role=log]{display:flex;flex-direction:column;overflow:auto;max-height:42dvh;min-height:54px;scrollbar-gutter:stable;margin-bottom:12px}
.faq-list{display:flex;flex-wrap:wrap;gap:6px;margin-block:8px 14px}
button,input,a{font:inherit;color:inherit}button,summary{cursor:pointer}
button, input,details{border:1px solid color-mix(in srgb,currentColor 42%,transparent);border-radius:${radius}px;background:transparent;padding:6px 10px;min-height:40px}
button:hover{background:color-mix(in srgb,${accent} 13%,transparent)}
details p{margin:8px 0 0}#chat-question:not([hidden]){display:grid;grid-template-columns:minmax(0,1fr) auto;gap:6px}
#chat-question label{grid-column:1/-1;font-weight:600}
#chat-question input{width:100%}
.handoff{margin:12px 0 3px}.handoff a{font-weight:600;text-underline-offset:3px} :focus-visible{outline:2px solid ${accent};outline-offset:2px}
</style></head><body><main>
<h1>${escape(chat.title)}</h1><p class="subtitle">Answers from this site. Chat messages aren’t sent or stored.</p>
<div role="log" aria-label="Conversation" aria-live="polite"><p class="bubble">${escape(chat.greeting)}</p></div>
<div class="faq-list" aria-label="Common questions">${questions}</div>
<form id="chat-question" hidden><label for="question">Ask a question</label><input id="question" name="question" required maxlength="240" autocomplete="off"><button>Send</button></form>
<p class="handoff"><a href="/forms/embed/${id}">Contact the team</a></p>
</main><script nonce="${nonce}">(${startFaqChat.toString()})();</script></body></html>`;
}
