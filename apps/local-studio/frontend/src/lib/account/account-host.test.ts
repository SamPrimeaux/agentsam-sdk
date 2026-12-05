import { test } from 'node:test';
import assert from 'node:assert/strict';
import { studioAccountHost } from './account-host.ts';

test('account settings persist follow mode without sending an image or companion ID', async (t) => {
  const photo = '/saved-photo.webp';
  let profile = { id: 'account', avatarSource: 'photo', avatarUrl: photo, profilePhotoUrl: photo };
  let portrait: string | null = '/brand/bella-portrait.png';
  const calls: unknown[] = [];
  t.mock.method(globalThis, 'fetch', async (input: string, init?: RequestInit) => {
    if (input === '/api/account/profile') {
      calls.push(JSON.parse(String(init?.body)));
      profile = { ...profile, avatarSource: 'active-companion' };
      return Response.json({ ok: true, profile });
    }
    if (input === '/api/settings/account-avatar') {
      return Response.json({ ok: true, follows_active: true, companion_url: portrait });
    }
    return Response.json({ ok: true, account: { profile } });
  });
  assert.equal((await studioAccountHost.readAccount()).profile.avatarUrl, photo);
  const followed = await studioAccountHost.updateAccountProfile({ avatarSource: 'active-companion' });
  assert.deepEqual(calls, [{ avatarSource: 'active-companion' }]);
  assert.equal(followed.avatarUrl, portrait);
  assert.equal(followed.profilePhotoUrl, photo);
  portrait = '/brand/geaux-portrait.png';
  assert.equal((await studioAccountHost.readAccount()).profile.avatarUrl, portrait);
  portrait = null;
  assert.equal((await studioAccountHost.readAccount()).profile.avatarUrl, photo);
});
