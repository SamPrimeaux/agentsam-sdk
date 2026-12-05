import test from 'node:test';
import assert from 'node:assert/strict';
import { handleStudioAccountAvatar, handleStudioUserPreferences } from './studio-user-preferences.js';

test('AgentSam app persists authenticated avatar preference without new tables', async () => {
  let json = '{"settings_general":{"openLastProject":true}}';
  const env = {
    DB: {
      prepare(sql) {
        return {
          bind(...args) {
            return {
              async first() { return { ui_preferences_json: json }; },
              async run() { json = args[1]; return { success: true }; }
            };
          }
        };
      }
    }
  };
  const url = 'https://agentsam.inneranimalmedia.com/api/settings/account-avatar';
  const guest = await handleStudioAccountAvatar(new Request(url), env, null);
  assert.equal(guest.status, 401);
  const put = await handleStudioAccountAvatar(new Request(url, {
    method: 'PUT', headers: { 'content-type': 'application/json', origin: 'https://agentsam.inneranimalmedia.com' },
    body: JSON.stringify({ avatar_url: '/brand/agentsam-gorilla/v1/pet/ledge/ledge-idle.svg' })
  }), env, 'signed-in-user');
  assert.equal(put.status, 200);
  const get = await handleStudioAccountAvatar(new Request(url), env, 'signed-in-user');
  assert.equal((await get.json()).avatar_url, '/brand/agentsam-gorilla/v1/pet/ledge/ledge-idle.svg');
  assert.equal(JSON.parse(json).settings_general.openLastProject, true, 'other preferences survive');
  const reject = await handleStudioAccountAvatar(new Request(url, {
    method: 'PUT', headers: { 'content-type':'application/json' },
    body: '{"avatar_url":"javascript:alert(1)"}'
  }), env, 'signed-in-user');
  assert.equal(reject.status, 400);
});

test('profile source is independent of saved photo and follows selected companion', async () => {
  let json = JSON.stringify({account_avatar_url:'/media/profile.png',inneranimal_companions:{activeId:'bella',customCompanions:[]}});
  const env = { DB: { prepare() { return { bind(...args) { return {
    async first() { return {ui_preferences_json:json}; },
    async run() { json=args[1]; return {success:true}; }
  }; } }; } } };
  const url = 'https://agentsam.inneranimalmedia.com/api/settings/account-avatar';
  const call = async (mode) => handleStudioAccountAvatar(new Request(url, mode ? {
    method:'PUT',headers:{'content-type':'application/json'},body:JSON.stringify({mode})
  } : {}),env,'signed-in-user');
  const initial = await (await call()).json();
  assert.equal(initial.mode,'auto');
  assert.equal(initial.avatar_url,'/media/profile.png');
  assert.match(initial.companion_url,/\/bella\/avatars\/bella-avatar-128\.png$/);
  const chosen = await (await call('companion')).json();
  assert.equal(chosen.mode,'companion');
  assert.equal(chosen.avatar_url,'/media/profile.png');
  json=JSON.stringify({...JSON.parse(json),inneranimal_companions:{activeId:'geaux',customCompanions:[]}});
  assert.match((await (await call()).json()).companion_url,/\/geaux\/avatars\/geaux-avatar-128\.png$/);
  assert.equal((await (await call('initials')).json()).mode,'initials');
  assert.equal(JSON.parse(json).account_avatar_url,'/media/profile.png');
  assert.equal((await call('invalid')).status,400);
});


test('command palette visibility is account-scoped and preserves existing UI preferences', async () => {
  const rows = new Map();
  const env = {
    DB: {
      prepare() {
        return {
          bind(accountId, serialized) {
            return {
              async first() {
                return { ui_preferences_json: rows.get(accountId) || '{}' };
              },
              async run() {
                rows.set(accountId, serialized);
                return { success: true };
              },
            };
          },
        };
      },
    },
  };
  const url = 'https://agentsam.inneranimalmedia.com/api/settings/preferences';
  const get = async (accountId) =>
    handleStudioUserPreferences(new Request(url), env, accountId);
  const put = async (accountId, body) =>
    handleStudioUserPreferences(new Request(url, {
      method: 'PUT',
      headers: {
        'content-type': 'application/json',
        origin: 'https://agentsam.inneranimalmedia.com',
      },
      body: JSON.stringify(body),
    }), env, accountId);

  assert.equal((await get(null)).status, 401);
  const defaults = await (await get('alice')).json();
  assert.deepEqual(defaults.preferences.commandVisibility, {});

  const saved = await put('alice', {
    openLastProject: true,
    showRuntimeReceipts: false,
    commandVisibility: { 'shell.new_terminal': false, 'chat.new': true },
  });
  assert.equal(saved.status, 200);
  const preferences = (await (await get('alice')).json()).preferences;
  assert.equal(preferences.openLastProject, true);
  assert.deepEqual(preferences.commandVisibility, {
    'shell.new_terminal': false,
    'chat.new': true,
  });

  const generalOnly = await put('alice', {
    openLastProject: false,
    showRuntimeReceipts: true,
  });
  assert.equal(generalOnly.status, 200);
  assert.deepEqual(
    (await (await get('alice')).json()).preferences.commandVisibility,
    { 'shell.new_terminal': false, 'chat.new': true },
    'general preference updates must preserve command visibility',
  );
  assert.deepEqual(
    (await (await get('bob')).json()).preferences.commandVisibility,
    {},
    'one account cannot inherit another account command settings',
  );

  const invalid = await put('alice', {
    openLastProject: false,
    showRuntimeReceipts: false,
    commandVisibility: { '../unsafe': false },
  });
  assert.equal(invalid.status, 400);
});

test('account profile follows the active companion without replacing the saved photo or legacy preference', async () => {
  const photoUrl = '/api/settings/account-avatar/assets/12345678-1234-1234-1234-123456789abc.webp';
  const accountRows = new Map([
    ['owner', { meta_json: JSON.stringify({ avatar_source: 'active-companion', profile_photo_url: photoUrl }) }],
    ['other', { meta_json: JSON.stringify({ avatar_source: 'photo' }) }],
  ]);
  const uiRows = new Map([
    ['owner', { account_avatar_mode: 'initials', inneranimal_companions: { activeId: 'bella', customCompanions: [] } }],
    ['other', { account_avatar_mode: 'photo', account_avatar_url: '/media/other-profile.webp' }],
  ]);
  const env = { DB: { prepare(sql) { return { bind(account) { return {
    async first() {
      return sql.includes('FROM accounts') ? accountRows.get(account) : { ui_preferences_json: JSON.stringify(uiRows.get(account)) };
    },
  }; } }; } } };
  const url = 'https://agentsam.inneranimalmedia.com/api/settings/account-avatar';
  const read = (account) => handleStudioAccountAvatar(new Request(url), env, account).then(response => response.json());
  const bella = await read('owner');
  assert.equal(bella.follows_active, true);
  assert.equal(bella.avatar_url, photoUrl);
  assert.match(bella.companion_url, /\/bella\/avatars\/bella-portrait-256\.png$/);
  uiRows.get('owner').inneranimal_companions.activeId = 'geaux';
  assert.match((await read('owner')).companion_url, /\/geaux\/avatars\/geaux-portrait-256\.png$/);
  assert.equal((await read('owner')).avatar_url, photoUrl);
  assert.equal(uiRows.get('owner').account_avatar_mode, 'initials');
  assert.equal((await read('other')).follows_active, undefined);
  assert.equal((await read('other')).avatar_url, '/media/other-profile.webp');
});
