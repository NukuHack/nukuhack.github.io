// ─── Is a newer deploy of this site available? ─────────────────────────────
// No build step stamps a version into the page, and the GitHub API would
// need one to compare against (plus its unauthenticated rate limit is
// 60 requests/hour/IP, so minute polling would eat the whole budget).
//
// GitHub Pages gives us both sides for free instead: every file in a
// deploy is served with that deploy's timestamp as Last-Modified, even
// files the commit did not touch. So document.lastModified is the loaded
// version, and a no-store HEAD request for /index.html is the server's
// version. Server newer than loaded means the tab is running an old
// deploy, whether it was stale from cache at load or a deploy landed
// while the tab stayed open.

export const UPDATE_POLL_MS = 60 * 1000;

// Last-Modified has one-second granularity and the loaded stamp round-trips
// through a local-time string, so ignore sub-second disagreement.
const EPSILON_MS = 1000;

export function isNewerVersion(serverLastModified, loadedLastModified) {
  const server = Date.parse(serverLastModified);
  const loaded = Date.parse(loadedLastModified);
  if (!Number.isFinite(server) || !Number.isFinite(loaded)) return false;
  return server > loaded + EPSILON_MS;
}

/**
 * The server's deploy stamp, or null when it cannot be known (offline,
 * local dev server without Last-Modified, ...). Null means "no opinion",
 * never "update available".
 */
export async function fetchServerStamp(fetchImpl) {
  const doFetch = fetchImpl || fetch;
  try {
    const res = await doFetch('/index.html', { method: 'HEAD', cache: 'no-store' });
    if (!res.ok) return null;
    return res.headers.get('last-modified');
  } catch {
    return null;
  }
}
