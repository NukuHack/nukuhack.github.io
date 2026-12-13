import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchServerStamp, isNewerVersion } from '../src/lib/versionCheck.js';

const LOADED = 'Sun, 13 Dec 2026 19:37:43 GMT';

test('a later deploy stamp is an update, same or earlier is not', () => {
  assert.equal(isNewerVersion('Sun, 13 Dec 2026 20:08:29 GMT', LOADED), true);
  assert.equal(isNewerVersion(LOADED, LOADED), false);
  assert.equal(isNewerVersion('Sun, 13 Dec 2026 19:00:00 GMT', LOADED), false);
});

test('sub-second disagreement is not an update', () => {
  // document.lastModified round-trips through a local-time string, so the
  // loaded stamp can land a fraction of a second off the header value.
  assert.equal(isNewerVersion('Sun, 13 Dec 2026 19:37:44 GMT', LOADED), false);
  assert.equal(isNewerVersion('Sun, 13 Dec 2026 19:37:45 GMT', LOADED), true);
});

test('missing or unparseable stamps never claim an update', () => {
  assert.equal(isNewerVersion(null, LOADED), false);
  assert.equal(isNewerVersion(undefined, LOADED), false);
  assert.equal(isNewerVersion('not a date', LOADED), false);
  assert.equal(isNewerVersion('Sun, 13 Dec 2026 20:08:29 GMT', ''), false);
});

test('fetchServerStamp reads Last-Modified from a no-store HEAD', async () => {
  let seen = null;
  const stamp = await fetchServerStamp(async (url, opts) => {
    seen = { url, opts };
    return { ok: true, headers: { get: (name) => (name === 'last-modified' ? LOADED : null) } };
  });
  assert.equal(stamp, LOADED);
  assert.equal(seen.url, '/index.html');
  assert.deepEqual(seen.opts, { method: 'HEAD', cache: 'no-store' });
});

test('fetchServerStamp is null (no opinion) on failure', async () => {
  const noHeader = await fetchServerStamp(async () => ({ ok: true, headers: { get: () => null } }));
  assert.equal(noHeader, null);
  const notOk = await fetchServerStamp(async () => ({ ok: false, headers: { get: () => LOADED } }));
  assert.equal(notOk, null);
  const offline = await fetchServerStamp(async () => { throw new Error('offline'); });
  assert.equal(offline, null);
});
