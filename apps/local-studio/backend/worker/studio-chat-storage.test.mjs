import assert from "node:assert/strict";
import test from "node:test";
import { createSqliteD1 } from "./work-sqlite-d1.js";
import { handleStudioChatHistory } from "./studio-chat-history.js";
import {
  handlePublicConversationShare,
  handleStudioConversationShares,
} from "./studio-conversation-shares.js";

const schema = `
CREATE TABLE accounts (id TEXT PRIMARY KEY);
CREATE TABLE projects (id TEXT PRIMARY KEY, owner_user_id TEXT NOT NULL, account_id TEXT NOT NULL);
CREATE TABLE agentsam_chat_sessions (
  conversation_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
  latest_digest_r2_key TEXT,
  digest_count INTEGER NOT NULL DEFAULT 0,
  last_compacted_at INTEGER,
  is_starred INTEGER NOT NULL DEFAULT 0,
  project_id TEXT,
  message_count INTEGER NOT NULL DEFAULT 1,
  r2_messages_key TEXT,
  r2_meta_key TEXT,
  total_tokens_in INTEGER NOT NULL DEFAULT 0,
  total_tokens_out INTEGER NOT NULL DEFAULT 0,
  last_model_key TEXT,
  last_turn_status TEXT,
  last_turn_error TEXT,
  last_turn_at INTEGER,
  artifact_count INTEGER NOT NULL DEFAULT 0,
  session_kind TEXT NOT NULL DEFAULT 'chat',
  parent_conversation_id TEXT REFERENCES agentsam_chat_sessions(conversation_id) ON DELETE SET NULL,
  expires_at INTEGER,
  state TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active','archived','trashed')),
  state_changed_at INTEGER NOT NULL DEFAULT 0,
  storage_bytes INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_chat_sessions_account_updated ON agentsam_chat_sessions(account_id,state,updated_at DESC);
CREATE INDEX idx_chat_sessions_parent ON agentsam_chat_sessions(parent_conversation_id) WHERE parent_conversation_id IS NOT NULL;
CREATE INDEX idx_chat_sessions_expires ON agentsam_chat_sessions(expires_at) WHERE expires_at IS NOT NULL;
CREATE TABLE agentsam_conversation_shares (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  conversation_id TEXT NOT NULL REFERENCES agentsam_chat_sessions(conversation_id) ON DELETE CASCADE,
  token TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  snapshot_json TEXT NOT NULL CHECK (json_valid(snapshot_json)),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  revoked_at INTEGER
);
CREATE INDEX idx_conv_shares_account ON agentsam_conversation_shares(account_id,created_at DESC);
CREATE INDEX idx_conv_shares_conversation ON agentsam_conversation_shares(conversation_id);
`;

async function setupDb() {
  const db = createSqliteD1();
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec(schema);
  await db.prepare("INSERT INTO accounts(id) VALUES (?), (?)").bind("acct-a", "acct-b").run();
  await db.prepare("INSERT INTO projects(id,owner_user_id,account_id) VALUES (?,?,?)").bind("project-a", "creator-a", "acct-a").run();
  await db.prepare("INSERT INTO projects(id,owner_user_id,account_id) VALUES (?,?,?)").bind("project-b", "creator-b", "acct-b").run();
  await db.prepare("INSERT INTO projects(id,owner_user_id,account_id) VALUES (?,?,?)").bind("project-c", "creator-c", "acct-a").run();
  await db.prepare(`INSERT INTO agentsam_chat_sessions
    (conversation_id,account_id,title,message_count,r2_messages_key)
    VALUES ('conv-a','acct-a','Account A chat',2,'agentsam/thread-payloads/conv-a/messages.jsonl'),
           ('conv-b','acct-b','Account B chat',1,'agentsam/thread-payloads/conv-b/messages.jsonl'),
           ('side-a','acct-a','Temporary drawer','0',NULL)`)
    .run();
  await db.prepare("UPDATE agentsam_chat_sessions SET session_kind='side_chat',expires_at=9999999999 WHERE conversation_id='side-a'").run();
  return db;
}

test("Studio history reads canonical account_id sessions and updates state without legacy columns", async () => {
  const db = await setupDb();
  try {
    const list = await handleStudioChatHistory(
      new Request("https://agentsam.inneranimalmedia.com/api/studio/chats"),
      { DB: db },
      "acct-a",
    );
    const body = await list.json();
    assert.deepEqual(body.chats.map((chat) => chat.id), ["conv-a"]);
    assert.equal(body.chats[0].pinned, false);
    assert.equal("r2MessagesKey" in body.chats[0], false);

    const privateLookup = await handleStudioChatHistory(
      new Request("https://agentsam.inneranimalmedia.com/api/studio/chats/conv-b"),
      { DB: db },
      "acct-a",
    );
    assert.equal(privateLookup.status, 404);

    const patch = await handleStudioChatHistory(new Request(
      "https://agentsam.inneranimalmedia.com/api/studio/chats/conv-a",
      { method: "PATCH", headers: { "content-type": "application/json" },
        body: JSON.stringify({ pinned: true, state: "archived", projectId: "project-a" }) },
    ), { DB: db }, "acct-a");
    assert.equal(patch.status, 200);
    const row = await db.prepare("SELECT * FROM agentsam_chat_sessions WHERE conversation_id=?").bind("conv-a").first();
    assert.equal(row.is_starred, 1);
    assert.equal(row.state, "archived");
    assert.equal(row.project_id, "project-a");
    assert.equal("is_archived" in row, false);
    assert.equal("lifecycle" in row, false);

    const restore = await handleStudioChatHistory(new Request(
      "https://agentsam.inneranimalmedia.com/api/studio/chats/conv-a",
      { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ state: "active" }) },
    ), { DB: db }, "acct-a");
    assert.equal(restore.status, 200);

    const deleted = await handleStudioChatHistory(new Request(
      "https://agentsam.inneranimalmedia.com/api/studio/chats/conv-a", { method: "DELETE" },
    ), { DB: db }, "acct-a");
    assert.equal(deleted.status, 200);
    const trashed = await db.prepare("SELECT state FROM agentsam_chat_sessions WHERE conversation_id=?").bind("conv-a").first();
    assert.equal(trashed.state, "trashed");
  } finally {
    db.close();
  }
});

test("Studio message reads honor the owner-scoped D1 R2 key across legacy and current prefixes", async () => {
  const db = await setupDb();
  try {
    await db.prepare(`UPDATE agentsam_chat_sessions SET r2_messages_key = ? WHERE conversation_id = ?`)
      .bind("context/acct-a/chats/conv-a/messages.jsonl", "conv-a").run();
    const transcript = JSON.stringify({ role: "assistant", content: "Legacy-key transcript" });
    const requestedKeys = [];
    const env = {
      DB: db,
      WEBSITE_ASSETS: { get: async (key) => {
        requestedKeys.push(key);
        return { text: async () => transcript };
      } },
    };
    const response = await handleStudioChatHistory(new Request(
      "https://agentsam.inneranimalmedia.com/api/studio/chats/conv-a/messages",
    ), env, "acct-a");
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.messages[0].content, "Legacy-key transcript");
    assert.deepEqual(requestedKeys, ["context/acct-a/chats/conv-a/messages.jsonl"]);
  } finally {
    db.close();
  }
});

test("Studio message reads use the account-scoped AgentSam R2 transcript without IAM or legacy bucket access", async () => {
  const db = await setupDb();
  try {
    const transcript = [
      { role: "user", content: "AgentSam R2 user message" },
      { role: "assistant", content: "AgentSam R2 assistant response" },
    ].map((message) => JSON.stringify(message)).join("\n");
    const requestedKeys = [];
    let iamCalls = 0;
    let legacyBucketCalls = 0;
    const env = {
      DB: db,
      WEBSITE_ASSETS: { get: async (key) => {
        requestedKeys.push(key);
        return { text: async () => transcript };
      } },
      AUTORAG_BUCKET: { get: async () => { legacyBucketCalls += 1; throw new Error("legacy bucket must not be used"); } },
      IAM_API: { fetch: async () => { iamCalls += 1; throw new Error("IAM service must not be called"); } },
    };
    const response = await handleStudioChatHistory(new Request(
      "https://agentsam.inneranimalmedia.com/api/studio/chats/conv-a/messages",
      { headers: { cookie: "legacy_session=must-not-forward" } },
    ), env, "acct-a");
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.source, "archive");
    assert.equal(body.messages[0].content, "AgentSam R2 user message");
    assert.deepEqual(requestedKeys, ["agentsam/thread-payloads/conv-a/messages.jsonl"]);
    assert.equal(iamCalls, 0);
    assert.equal(legacyBucketCalls, 0);
  } finally {
    db.close();
  }
});

test("sharing snapshots are built from the owned session transcript and revoke to the same public 404", async () => {
  const db = await setupDb();
  try {
    const origin = "https://agentsam.inneranimalmedia.com";
    const messages = [
      { role: "user", content: "Actual user message" },
      { role: "assistant", content: "Actual assistant response" },
    ];
    let iamCalls = 0;
    let legacyBucketCalls = 0;
    const transcript = messages.map((message) => JSON.stringify(message)).join("\n");
    const env = {
      DB: db,
      WEBSITE_ASSETS: { get: async (key) => {
        assert.equal(key, "agentsam/thread-payloads/conv-a/messages.jsonl");
        return { text: async () => transcript };
      } },
      AUTORAG_BUCKET: { get: async () => { legacyBucketCalls += 1; throw new Error("legacy bucket must not be used"); } },
      IAM_API: { fetch: async () => { iamCalls += 1; throw new Error("IAM service must not be called"); } },
    };
    const create = await handleStudioConversationShares(new Request(`${origin}/api/studio/conversation-shares`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({
        conversationId: "conv-a",
        title: "Forged client title",
        messages: [{ role: "assistant", content: "Forged client transcript" }],
      }),
    }), env, "acct-a", new URL(`${origin}/api/studio/conversation-shares`));
    assert.equal(create.status, 201);
    const created = await create.json();
    const token = new URL(created.link.url).pathname.split("/").pop();
    const shareRow = await db.prepare("SELECT account_id,conversation_id,title,snapshot_json FROM agentsam_conversation_shares WHERE id=?")
      .bind(created.link.id).first();
    assert.equal(shareRow.account_id, "acct-a");
    assert.equal(shareRow.conversation_id, "conv-a");
    assert.equal(shareRow.title, "Account A chat");
    assert.equal(iamCalls, 0);
    assert.equal(legacyBucketCalls, 0);
    assert.match(shareRow.snapshot_json, /Actual assistant response/);
    assert.doesNotMatch(shareRow.snapshot_json, /Forged client/);

    const publicPage = await handlePublicConversationShare(new Request(`${origin}/share/${token}`), env, token);
    assert.equal(publicPage.status, 200);
    const html = await publicPage.text();
    assert.match(html, /Actual user message/);
    assert.match(html, /Actual assistant response/);
    assert.doesNotMatch(html, /Forged client/);

    const list = await handleStudioConversationShares(new Request(
      `${origin}/api/studio/conversation-shares?conversation_id=conv-a`,
    ), env, "acct-a", new URL(`${origin}/api/studio/conversation-shares?conversation_id=conv-a`));
    assert.equal((await list.json()).links.length, 1);

    const otherAccountAttempt = await handleStudioConversationShares(new Request(`${origin}/api/studio/conversation-shares`, {
      method: "POST", headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ conversationId: "conv-b" }),
    }), env, "acct-a", new URL(`${origin}/api/studio/conversation-shares`));
    assert.equal(otherAccountAttempt.status, 404);

    const revoke = await handleStudioConversationShares(new Request(
      `${origin}/api/studio/conversation-shares/${created.link.id}`, { method: "DELETE", headers: { origin } },
    ), env, "acct-a", new URL(`${origin}/api/studio/conversation-shares/${created.link.id}`));
    assert.equal(revoke.status, 200);
    const afterRevoke = await handlePublicConversationShare(new Request(`${origin}/share/${token}`), env, token);
    assert.equal(afterRevoke.status, 404);
  } finally {
    db.close();
  }
});

test("Studio Work creates owner-scoped sessions and persists transcripts to AgentSam ARTIFACTS R2", async () => {
  const db = await setupDb();
  try {
    const objects = new Map();
    const writes = [];
    const env = {
      DB: db,
      ARTIFACTS: {
        async put(key, value, options = {}) {
          writes.push(key);
          objects.set(key, {
            value: String(value),
            customMetadata: options.customMetadata || {},
          });
        },
        async get(key) {
          const object = objects.get(key);
          return object ? {
            customMetadata: object.customMetadata,
            text: async () => object.value,
          } : null;
        },
      },
    };
    const messages = [
      { id: "new-user", role: "user", content: "Persist this conversation", createdAt: 1_764_000_000_000 },
      { id: "new-assistant", role: "assistant", content: "Saved by AgentSam", createdAt: 1_764_000_001_000 },
    ];
    const write = await handleStudioChatHistory(new Request(
      "https://agentsam.inneranimalmedia.com/api/studio/chats/conv-new/messages",
      { method: "PUT", headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: "Local transcript", messages, sessionKind: "chat", projectId: "project-a" }) },
    ), env, "acct-a");
    assert.equal(write.status, 200);
    assert.deepEqual(await write.json(), { ok: true, source: "agentsam_r2", messageCount: 2 });
    assert.deepEqual(writes, ["agentsam/thread-payloads/conv-new/messages.jsonl"]);

    const row = await db.prepare("SELECT account_id,title,project_id,message_count,storage_bytes,r2_messages_key FROM agentsam_chat_sessions WHERE conversation_id=?")
      .bind("conv-new").first();
    assert.equal(row.account_id, "acct-a");
    assert.equal(row.title, "Local transcript");
    assert.equal(row.project_id, "project-a");
    assert.equal(row.message_count, 2);
    assert.ok(row.storage_bytes > 0);

    const move = await handleStudioChatHistory(new Request(
      "https://agentsam.inneranimalmedia.com/api/studio/chats/conv-new",
      { method: "PATCH", headers: { "content-type": "application/json" },
        body: JSON.stringify({ projectId: "project-c" }) },
    ), env, "acct-a");
    assert.equal(move.status, 200);
    assert.equal(
      (await db.prepare("SELECT project_id FROM agentsam_chat_sessions WHERE conversation_id=?").bind("conv-new").first()).project_id,
      "project-c",
    );

    const unlink = await handleStudioChatHistory(new Request(
      "https://agentsam.inneranimalmedia.com/api/studio/chats/conv-new",
      { method: "PATCH", headers: { "content-type": "application/json" },
        body: JSON.stringify({ projectId: null }) },
    ), env, "acct-a");
    assert.equal(unlink.status, 200);

    const laterWrite = await handleStudioChatHistory(new Request(
      "https://agentsam.inneranimalmedia.com/api/studio/chats/conv-new/messages",
      { method: "PUT", headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: "Local transcript", messages, sessionKind: "chat", projectId: "project-a" }) },
    ), env, "acct-a");
    assert.equal(laterWrite.status, 200);
    assert.equal(
      (await db.prepare("SELECT project_id FROM agentsam_chat_sessions WHERE conversation_id=?").bind("conv-new").first()).project_id,
      null,
    );
    assert.equal(writes.length, 2);

    const read = await handleStudioChatHistory(new Request(
      "https://agentsam.inneranimalmedia.com/api/studio/chats/conv-new/messages",
    ), env, "acct-a");
    const readBody = await read.json();
    assert.equal(read.status, 200);
    assert.deepEqual(readBody.messages, messages);

    const otherAccount = await handleStudioChatHistory(new Request(
      "https://agentsam.inneranimalmedia.com/api/studio/chats/conv-new/messages",
      { method: "PUT", headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: "Attempted takeover", messages }) },
    ), env, "acct-b");
    assert.equal(otherAccount.status, 404);
    assert.equal(writes.length, 2);
  } finally {
    db.close();
  }
});

test("Studio Work rejects a project conversation when the project belongs to another account", async () => {
  const db = await setupDb();
  try {
    const writes = [];
    const response = await handleStudioChatHistory(new Request(
      "https://agentsam.inneranimalmedia.com/api/studio/chats/conv-cross-project/messages",
      { method: "PUT", headers: { "content-type": "application/json" },
        body: JSON.stringify({
          title: "Cross-account project",
          messages: [{ id: "message-1", role: "user", content: "Hello" }],
          projectId: "project-b",
        }) },
    ), {
      DB: db,
      ARTIFACTS: { put: async (...args) => writes.push(args) },
    }, "acct-a");
    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), { error: "project_not_found" });
    assert.equal(
      (await db.prepare("SELECT COUNT(*) AS count FROM agentsam_chat_sessions WHERE conversation_id='conv-cross-project'").first()).count,
      0,
    );
    assert.equal(writes.length, 0);
  } finally {
    db.close();
  }
});

test("Studio transcript writes reject oversized and malformed messages before R2 mutation", async () => {
  const db = await setupDb();
  try {
    const writes = [];
    const env = {
      DB: db,
      ARTIFACTS: { put: async (...args) => writes.push(args) },
    };
    const malformed = await handleStudioChatHistory(new Request(
      "https://agentsam.inneranimalmedia.com/api/studio/chats/conv-a/messages",
      { method: "PUT", headers: { "content-type": "application/json" },
        body: JSON.stringify({ messages: [{ id: "bad id", role: "user", content: "x" }] }) },
    ), env, "acct-a");
    assert.equal(malformed.status, 400);
    assert.equal(writes.length, 0);
  } finally {
    db.close();
  }
});
