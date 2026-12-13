// ─────────────────────────────────────────────────────────────────────────
//  DOCX + DOCX → DOCX (append the second document below the first)
//
//  Moved here from the standalone docx_merger.html in the `script` repo.
//  Uses @jonathanhotono/browser-docx-merger (CDN, lazy-loaded only when a
//  merge actually happens, like the other document dependencies).
//  Everything runs in the browser; nothing is uploaded.
// ─────────────────────────────────────────────────────────────────────────

const MERGER_URL =
  'https://unpkg.com/@jonathanhotono/browser-docx-merger/dist/index.global.js';

let _mergerPromise = null;
function ensureMerger() {
  if (window.DocxMerger) return Promise.resolve(window.DocxMerger);
  if (!_mergerPromise) {
    _mergerPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = MERGER_URL;
      s.async = true;
      s.onload = () => {
        if (window.DocxMerger) resolve(window.DocxMerger);
        else {
          _mergerPromise = null;
          reject(new Error('DOCX merger library loaded but did not initialise'));
        }
      };
      s.onerror = () => {
        _mergerPromise = null; // allow a retry after a network hiccup
        reject(new Error(`Failed to load ${MERGER_URL}`));
      };
      document.head.appendChild(s);
    });
  }
  return _mergerPromise;
}

/**
 * Append `second` below `first`, keeping both documents' formatting.
 * @param {File} first  the document on top
 * @param {File} second the document appended below it
 * @returns {Promise<Blob>} the merged .docx
 */
export async function mergeDocxFiles(first, second) {
  const DocxMerger = await ensureMerger();
  return DocxMerger.mergeDocxFromFiles([first, second], {
    insertEnd: true, // append second doc after first
    mergeStyles: true, // keep original formatting
    mergeNumbering: true, // keep lists / numbering
    mergeFootnotes: true, // carry over footnotes
    pageBreaks: false, // no extra blank page between docs
  });
}
