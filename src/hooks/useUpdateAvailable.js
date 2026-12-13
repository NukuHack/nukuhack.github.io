import { useEffect, useState } from 'react';
import { UPDATE_POLL_MS, fetchServerStamp, isNewerVersion } from '../lib/versionCheck.js';

// Dismissing hides the notice for that one deploy (per tab session);
// the next deploy has a different stamp and shows it again.
const DISMISS_KEY = 'update-dismissed-stamp';

function readDismissed() {
  try {
    return sessionStorage.getItem(DISMISS_KEY);
  } catch {
    return null;
  }
}

/**
 * Watches for a newer deploy than the one this tab loaded. Checks on
 * mount (catches a page served stale from cache), then once a minute,
 * and whenever the tab becomes visible or regains focus. Never reloads
 * anything itself; the caller decides what to show.
 */
export function useUpdateAvailable() {
  const [stamp, setStamp] = useState(null);
  const [dismissed, setDismissed] = useState(readDismissed);

  useEffect(() => {
    let alive = true;
    const check = async () => {
      if (document.visibilityState === 'hidden') return;
      const serverStamp = await fetchServerStamp();
      if (alive && serverStamp && isNewerVersion(serverStamp, document.lastModified)) {
        setStamp(serverStamp);
      }
    };
    check();
    const timer = setInterval(check, UPDATE_POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible') check();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', check);
    return () => {
      alive = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', check);
    };
  }, []);

  const dismiss = () => {
    setDismissed(stamp);
    try {
      sessionStorage.setItem(DISMISS_KEY, stamp);
    } catch {
      // Private mode etc.: the notice just comes back on the next load.
    }
  };

  return { updateAvailable: stamp !== null && stamp !== dismissed, dismiss };
}
