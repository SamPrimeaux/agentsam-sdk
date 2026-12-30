import { test } from 'node:test';
import assert from 'node:assert/strict';
import { studioAccountHost } from './account-host.ts';
import { accountSession } from './sessions.ts';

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

test("sessions carry readable names and real dates from either stored format", () => {
  const row = { id: "s1", type: "browser", provider: null, current: true, device: "iPhone", browser: "Safari", device_name: null };
  assert.deepEqual(accountSession({ ...row, created_at: "2026-12-29 17:00:00", last_active_at: 1798565000, expires_at: "2027-01-28T17:00:00.000Z" }), {
    id: "s1", type: "browser", provider: "", current: true, device: "iPhone", browser: "Safari", deviceName: null,
    createdAt: Date.UTC(2026, 11, 29, 17) / 1000, lastActiveAt: 1798565000, expiresAt: Date.UTC(2027, 0, 28, 17) / 1000,
  });
  assert.equal(accountSession({ ...row, created_at: null, last_active_at: "not a date", expires_at: null }).lastActiveAt, null);
});
