import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import assert from 'node:assert/strict';
import test from 'node:test';

const portal = new URL('../src/frontend/auth-portal/', import.meta.url);
const read = path => readFileSync(new URL(path, portal), 'utf8');

test('one accessible ChatGPT sign-in affordance on each portal page, hidden until configured', () => {
  for (const page of ['login', 'signup']) {
    const html = read('pages/' + page + '.html');
    const buttons = html.match(/<a\b[^>]*\bdata-oai-siwc-button\b[^>]*>/g) || [];
    assert.equal(buttons.length, 1);
    assert.match(buttons[0], /href="\/api\/oauth\/openai\/start"/);
    assert.match(buttons[0], /\bhidden\b/);
    assert.match(html, /<img src="\/shared\/chatgpt-logo-white\.svg" alt=""/);
    assert.match(html, /(?:Sign in|Continue) with ChatGPT/);
  }
  assert.match(read('shared/chatgpt-sign-in.css'), /:not\(\[hidden\]\)/);
  assert.match(read('shared/chatgpt-logo-white.svg'), /<svg\b/);
});

test('first-party branding is shortened without renaming third-party tenant portals', async () => {
  for (const [name, expected] of [['AgentSam Local Studio', 'AgentSam'], ['Example Studio', 'Example Studio']]) {
    const title = { textContent: '' };
    const subtitle = { textContent: '', getAttribute: () => 'signin' };
    const document = {
      documentElement: {}, title: 'Sign in | App', querySelector: () => null,
      querySelectorAll: selector => selector === '[data-company-name]' ? [title] :
        selector === '[data-company-subtitle]' ? [subtitle] : [],
    };
    runInNewContext(read('shared/company-branding.js'), {
      document, fetch: async () => ({ ok: true, json: async () => ({ ok: true, company: { name } }) }),
    });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(title.textContent, expected);
    assert.equal(subtitle.textContent, 'Sign in to ' + expected);
    assert.equal(document.title, 'Sign in | ' + expected);
  }
});
