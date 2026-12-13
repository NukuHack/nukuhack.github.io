// ─── Shared "unsaved changes" registry ─────────────────────────────────────
// Pages with work that can be lost (Document, UrlTable) register their
// dirty state here through useUnsavedGuard. Anything that would throw
// that work away consults the registry first: tab close / reload
// (beforeunload), in-app navigation (link clicks, Back button — neither
// fires beforeunload), and the navbar's new-version reload button.
//
// The state lives on globalThis so every copy of this module, however it
// was loaded, agrees on whether unsaved work exists.

const state = globalThis.__unsavedGuardState
  || (globalThis.__unsavedGuardState = { dirty: new Map(), leaveAllowedAt: 0, restoring: false });

export const LEAVE_MESSAGE = 'You have unsaved changes. Leave without saving?';

// A confirmed leave is followed immediately by either a popstate (in-app
// navigation) or beforeunload (real navigation / reload). The allowance
// lets that one follow-up through without prompting a second time, and
// expires quickly so it can never suppress a later, unrelated prompt.
const ALLOWANCE_MS = 1000;

export function setUnsaved(id, dirty, path) {
  if (dirty) state.dirty.set(id, path || null);
  else state.dirty.delete(id);
}

export function clearUnsaved(id) {
  state.dirty.delete(id);
}

export function hasUnsaved() {
  return state.dirty.size > 0;
}

export function allowLeaveOnce(now = Date.now()) {
  state.leaveAllowedAt = now;
}

export function consumeLeaveAllowance(now = Date.now()) {
  const allowed = state.leaveAllowedAt > 0 && now - state.leaveAllowedAt <= ALLOWANCE_MS;
  state.leaveAllowedAt = 0;
  return allowed;
}

/**
 * Ask before discarding unsaved work. Returns true when leaving may
 * proceed (nothing unsaved, or the user confirmed). A confirmation also
 * arms the one-time allowance for the navigation that follows.
 */
export function confirmLeave(message = LEAVE_MESSAGE, confirmImpl) {
  if (!hasUnsaved()) return true;
  const ask = confirmImpl || ((text) => window.confirm(text));
  if (!ask(message)) return false;
  allowLeaveOnce();
  return true;
}

/**
 * Whether a link click would leave the current page and lose unsaved
 * work. New-tab clicks, downloads, in-page anchors and same-page links
 * never count; everything else that changes the path (or the origin)
 * does.
 */
export function shouldGuardNavigation(click) {
  if (click.button !== 0 || click.modified || click.download) return false;
  if (click.target && click.target !== '_self') return false;
  if (!click.href) return false;
  let url;
  let current;
  try {
    current = new URL(click.currentHref);
    url = new URL(click.href, current);
  } catch {
    return false;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  if (url.origin === current.origin && url.pathname === current.pathname) return false;
  return true;
}

// Back/Forward guard, installed when this module first loads — which is
// before the router mounts, because the navbar pulls this module in.
// That ordering is the whole point: if the router's popstate listener
// ran first it would navigate, unmount the dirty page, and the guard
// would never get to ask. Running first, a cancelled leave can put the
// guarded path back before the router reads the location.
if (typeof window !== 'undefined' && !state.popstateInstalled) {
  state.popstateInstalled = true;
  window.addEventListener('popstate', () => {
    if (state.restoring || !hasUnsaved()) return;
    const guardedPath = state.dirty.values().next().value;
    if (!guardedPath || window.location.pathname === guardedPath) return;
    if (consumeLeaveAllowance()) return;
    if (window.confirm(LEAVE_MESSAGE)) return;
    state.restoring = true;
    window.history.pushState(null, '', guardedPath);
    window.dispatchEvent(new PopStateEvent('popstate'));
    state.restoring = false;
  });
}
