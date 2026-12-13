import { useEffect } from 'react';
import {
  clearUnsaved,
  confirmLeave,
  consumeLeaveAllowance,
  setUnsaved,
  shouldGuardNavigation,
} from '../lib/unsavedGuard.js';

/**
 * Guards unsaved work on a page, registered under `id`. While `dirty`:
 *   - tab close / browser reload / leaving the site gets the browser's
 *     own beforeunload prompt (custom text is not allowed there);
 *   - clicking a link to another page asks first (in-app navigation
 *     never fires beforeunload, so without this it was silent);
 *   - the Back/Forward buttons ask first, and cancelling puts the
 *     guarded page back in the address bar and the router.
 * The dirty flag is also registered globally, so the navbar's
 * new-version reload button can ask with a clearer message instead of
 * relying on the generic browser prompt alone.
 */
export function useUnsavedGuard(id, dirty) {
  useEffect(() => {
    setUnsaved(id, dirty, window.location.pathname);
  }, [id, dirty]);

  useEffect(() => () => clearUnsaved(id), [id]);

  useEffect(() => {
    if (!dirty) return undefined;

    const onBeforeUnload = (e) => {
      if (consumeLeaveAllowance()) return;
      e.preventDefault();
      e.returnValue = '';
    };

    const onClick = (e) => {
      const anchor = e.target && e.target.closest ? e.target.closest('a[href]') : null;
      if (!anchor) return;
      const guard = shouldGuardNavigation({
        href: anchor.getAttribute('href'),
        currentHref: window.location.href,
        button: e.button,
        modified: e.metaKey || e.ctrlKey || e.shiftKey || e.altKey,
        target: anchor.getAttribute('target'),
        download: anchor.hasAttribute('download'),
      });
      if (!guard) return;
      if (confirmLeave()) return;
      e.preventDefault();
      e.stopPropagation();
    };

    // Back/Forward is handled by the registry module itself; its
    // popstate listener has to predate the router's. See unsavedGuard.js.
    window.addEventListener('beforeunload', onBeforeUnload);
    document.addEventListener('click', onClick, true);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      document.removeEventListener('click', onClick, true);
    };
  }, [dirty]);
}
