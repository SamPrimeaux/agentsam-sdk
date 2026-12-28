import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { registerHooks } from 'node:module';

// The built browser entry imports theme.css; the DOM regression tests exercise behavior.
registerHooks({ load(url, context, nextLoad) {
  if (url.endsWith('.css')) return { format: 'module', source: '', shortCircuit: true };
  return nextLoad(url, context);
} });
const { MailSurface, WorkProduct } = await import('../dist/frontend/index.js');
import { populatedWorkFixture } from './fixtures/work-host.ts';

const message = (id, threadId, subject, sender, body) => ({
  id, threadId, subject, from: sender, to: 'me@example.test', body,
  preview: body, receivedLabel: 'Today', direction: 'inbound', unread: true,
  externalMessageId: 'external-' + id,
});
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};

async function mount(t) {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'https://studio.example/' });
  const globals = { window: dom.window, document: dom.window.document, navigator: dom.window.navigator, IS_REACT_ACT_ENVIRONMENT: true };
  const original = Object.fromEntries(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  const { createRoot } = await import('react-dom/client');
  const root = createRoot(document.getElementById('root'));
  t.after(async () => {
    await act(async () => root.unmount());
    dom.window.close();
    for (const [key, descriptor] of Object.entries(original)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });
  const reader = () => document.querySelector('.agentsam-work-mail-reader');
  return {
    render: async (component, props) => act(async () => root.render(React.createElement(component, props))),
    click: async (text) => {
      const button = [...document.querySelectorAll('button')].find(button => button.textContent.includes(text));
      assert.ok(button, 'button not found: ' + text);
      await act(async () => button.click());
    },
    reader,
  };
}

test('thread display and Reply are scoped to selection even while another request is pending', async t => {
  const ui = await mount(t);
  const a = message('a', 'thread-a', 'Subject alpha', 'alpha@example.test', 'alpha summary');
  const b = message('b', 'thread-b', 'Subject bravo', 'bravo@example.test', 'bravo summary');
  const c = message('c', 'thread-c', 'Subject charlie', 'charlie@example.test', 'charlie summary');
  const requests = new Map();
  const onLoadThread = id => {
    const pending = deferred();
    requests.set(id, pending);
    return pending.promise;
  };
  const props = {
    messages: [a, b, c], activeConnectionId: 'mailbox-1', onLoadThread,
    addresses: [{ id: 'address', address: 'me@example.test', status: 'active', canSend: true }],
    onSend: async () => {},
  };
  await ui.render(MailSurface, props);
  await act(async () => requests.get('thread-a').resolve({
    id: 'thread-a', subject: a.subject, messages: [{ ...a, body: 'ALPHA PRIVATE BODY' }],
  }));
  assert.match(ui.reader().textContent, /ALPHA PRIVATE BODY/);
  await ui.click('Subject bravo');
  assert.match(ui.reader().textContent, /Subject bravo/);
  assert.doesNotMatch(ui.reader().textContent, /ALPHA PRIVATE BODY/);
  await ui.click('Reply');
  const recipient = [...document.querySelectorAll('input')].find(el => el.value === 'bravo@example.test');
  assert.ok(recipient, 'Reply must target the selected message, not the previous thread');
  await ui.click('Subject charlie');
  await act(async () => requests.get('thread-c').resolve({
    id: 'thread-c', subject: c.subject, messages: [{ ...c, body: 'CHARLIE PRIVATE BODY' }],
  }));
  await act(async () => requests.get('thread-b').resolve({
    id: 'thread-b', subject: b.subject, messages: [{ ...b, body: 'OBSOLETE BRAVO BODY' }],
  }));
  assert.match(ui.reader().textContent, /CHARLIE PRIVATE BODY/);
  assert.doesNotMatch(ui.reader().textContent, /OBSOLETE BRAVO BODY/);
  const newMailbox = { ...c, subject: 'Subject new mailbox', body: 'new mailbox summary' };
  await ui.render(MailSurface, { ...props, messages: [newMailbox], activeConnectionId: 'mailbox-2' });
  assert.match(ui.reader().textContent, /Subject new mailbox/);
  assert.doesNotMatch(ui.reader().textContent, /CHARLIE PRIVATE BODY/);
  await act(async () => requests.get('thread-c').resolve({
    id: 'mismatched-thread', subject: 'Unexpected', messages: [a],
  }));
  assert.doesNotMatch(ui.reader().textContent, /alpha summary/);
  assert.match(ui.reader().textContent, /did not match the selected thread/);
  await ui.click('Retry conversation');
  assert.match(ui.reader().textContent, /Loading conversation/);
  await act(async () => requests.get('thread-c').resolve({
    id: 'thread-c', subject: newMailbox.subject, messages: [{ ...newMailbox, body: 'CURRENT MAILBOX BODY' }],
  }));
  assert.match(ui.reader().textContent, /CURRENT MAILBOX BODY/);
  assert.doesNotMatch(ui.reader().textContent, /did not match the selected thread/);
});

test('opening a thread updates its unread state without refetching the inbox', async t => {
  const ui = await mount(t);
  const a = message('a', 'thread-a', 'Subject alpha', 'alpha@example.test', 'alpha summary');
  let snapshots = 0;
  const pending = deferred();
  const host = {
    snapshot: async () => {
      snapshots++;
      return { ...populatedWorkFixture, mail: [a], activeMailConnectionId: 'mailbox-1' };
    },
    getMailThread: () => pending.promise,
  };
  await ui.render(WorkProduct, { host, surface: 'mail', onNavigate: () => {} });
  assert.equal(snapshots, 1);
  const rowSubject = () => [...document.querySelectorAll('.agentsam-work-mail-list-body button div')]
    .find(el => el.textContent === a.subject);
  assert.equal(rowSubject()?.style.fontWeight, '700');
  await act(async () => pending.resolve({ id: 'thread-a', subject: a.subject, messages: [a] }));
  assert.equal(snapshots, 1, 'opening a read thread must not request the complete inbox again');
  assert.match(ui.reader().textContent, /alpha summary/);
  assert.equal(rowSubject()?.style.fontWeight, '500');
});
