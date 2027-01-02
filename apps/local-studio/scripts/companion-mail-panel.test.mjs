import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '../../..');
const read = (path) => readFileSync(resolve(root, path), 'utf8');

test('companion Mail panel shows the real inbox in place and never redirects to full mail', () => {
  const panel = read('apps/local-studio/frontend/agentsam/CompanionMail.tsx');
  const stage = read('apps/local-studio/frontend/agentsam/CompanionStage.tsx');

  // The panel is wired into the companion stage Mail tab.
  assert.match(stage, /panel === 'Mail' && <CompanionMail \/>/);

  // Real endpoints only: mailbox list, folder-scoped previews, full thread,
  // and the compose endpoint behind reply/forward.
  assert.ok(panel.includes("'/api/mail/addresses'"));
  assert.ok(panel.includes("'/api/mail/threads?addressId=' + encodeURIComponent(activeAddressId) + '&folder=' + folder"));
  assert.ok(panel.includes("'/api/mail/threads/' + encodeURIComponent(item.threadId)"));
  assert.ok(panel.includes("'/api/mail/messages'"));

  // Inbox/Sent toggle plus sender/subject/time/preview/unread rows.
  assert.match(panel, /\['inbox', 'Inbox', Inbox\], \['sent', 'Sent', Send\]/);
  assert.match(panel, /aria-pressed=\{!approvalFolder && folder === name\}/);
  assert.match(panel, /companion-mail-unread-dot/);
  assert.match(panel, /companion-mail-preview/);
  assert.match(panel, /formatMailTime\(item\)/);

  // A connected mailbox is preferred over a newer pending reservation, and
  // non-active mailboxes explain themselves instead of showing fake mail.
  assert.match(panel, /owned\.find\(item => item\.status === 'active'\)/);
  assert.match(panel, /Connected · \{mailbox\.address\}/);
  assert.match(panel, /routing and sender verification still required/);
  assert.match(panel, /No messages in this inbox yet\./);
  assert.match(panel, /Nothing sent from this mailbox yet\./);

  // Clicking a message opens the shared modal reader, not a navigation.
  assert.match(panel, /from '@\/components\/ui\/dialog'/);
  assert.match(panel, /<Dialog open=\{!!openPreview\}/);
  assert.match(panel, /onClick=\{\(\) => openMessage\(item\)\}/);
  assert.doesNotMatch(panel, /<details/);
  assert.doesNotMatch(panel, /window\.location|Navigate|navigate\(/);

  // The full-page mailbox stays independent behind one explicit link.
  assert.match(panel, /<a href="\/mail">Open full mail<\/a>/);
  assert.doesNotMatch(panel, /href="\/admin\/mail"/);
  const mailRoute = read('apps/local-studio/frontend/src/routes/(apps)/mail.tsx');
  assert.match(mailRoute, /<Navigate to="\/admin\/mail" search=\{true\} replace \/>/);
});

test('companion Mail modal replies and forwards through the real send endpoint, honestly gated', () => {
  const panel = read('apps/local-studio/frontend/agentsam/CompanionMail.tsx');

  assert.match(panel, /startCompose\('reply'\)/);
  assert.match(panel, /startCompose\('forward'\)/);
  // Reply keeps the thread and references the original message.
  assert.match(panel, /threadId: openPreview\.threadId/);
  assert.match(panel, /inReplyTo: latestMessage\.externalMessageId/);
  assert.match(panel, /stripSubjectPrefix\(subject, 'Re'\)/);
  assert.match(panel, /stripSubjectPrefix\(subject, 'Fwd'\)/);
  assert.match(panel, /Forwarded message/);
  // The endpoint queues delivery; the copy says so instead of claiming sent.
  assert.match(panel, /queued for delivery from/);
  // Unverified senders get disabled actions with the reason, not a fake send.
  assert.match(panel, /disabled=\{!sendable \|\| threadLoading \|\| !!threadError\}/);
  assert.match(panel, /Sending isn’t verified for this mailbox yet/);
  assert.match(panel, /mailbox\.provider === 'google_gmail' \|\| mailbox\.verification_status === 'verified'/);
});

test('mail reader has real message selection and settings, with separate existing mail approval queue',()=>{
  const panel = read('apps/local-studio/frontend/agentsam/CompanionMail.tsx');
  assert.match(panel,/companion-mail-reader-list/);
  assert.match(panel,/<IconAction\b[^>]*label="Agent mail settings"/);
  const iconAction = read('apps/local-studio/frontend/src/components/ui/icon-action.tsx');
  assert.match(iconAction,/aria-label=\{label\}/);
  assert.match(iconAction,/<TooltipContent/);
  assert.match(panel,/Dialog open=\{settingsOpen\}/);
  assert.match(panel,/CodeApprovalMenu inline resourceFilter="mail"/);
  assert.match(panel,/hasAttachments &&/);
  assert.match(panel,/openMessages.find\(message => message.id === openPreview\?\.id\)/);
});
test('conversation activity only uses exact thread records and opens a real run events inspector',()=>{
  const stage = read('apps/local-studio/frontend/agentsam/CompanionStage.tsx');
  const activity = read('apps/local-studio/frontend/agentsam/CompanionActivity.tsx');
  assert.match(stage,/CompanionActivity key=\{chat.id\} chat=\{chat\}/);
  assert.match(activity,/run.conversationId === chat.id/);
  assert.match(activity,/events\?limit=200/);
  assert.match(activity,/Dialog open=\{Boolean\(turn \|\| run\)\}/);
  assert.match(activity,/No execution steps recorded/);
});
