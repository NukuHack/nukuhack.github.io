import { useEffect, useRef, useState } from 'react';
import '../styles/markdown.css';
import '../styles/prism-theme.css';
import '../styles/document.css';
import { FORMAT_REGISTRY } from '../lib/documentViewer.js';
import { ensurePrism } from '../lib/md2docx.js';
import { SHOWCASE_MARKDOWN, SAMPLE_LATEX } from '../lib/samples.js';
import { texToMarkdownText } from '../lib/markdownRuntime.js';
import {
  SAMPLE_MARKDOWN,
  fileExt,
  baseName,
  downloadBlob,
  getConversions,
  markdownToDocxBlob,
  docxToMarkdown,
  documentToHtmlPage,
} from '../lib/convert.js';
import { readClipboardImage, readClipboardImageFromEvent, blobToDataUrl, getImageDimensions } from '../lib/image.js';
import { mergeDocxFiles } from '../lib/docxMerge.js';
import { useModal } from '../context/ModalContext.jsx';
import { useUnsavedGuard } from '../hooks/useUnsavedGuard.js';

function detectHandler(file) {
  const name = (file.name || '').toLowerCase();
  const ext = name.includes('.') ? name.split('.').pop() : '';
  const mime = (file.type || '').toLowerCase();

  for (const h of FORMAT_REGISTRY) {
    if (h.extensions && h.extensions.includes(ext)) return h;
  }
  for (const h of FORMAT_REGISTRY) {
    if (!h.mimeTypes) continue;
    for (const m of h.mimeTypes) {
      if (m.endsWith('/*')) {
        if (mime.startsWith(m.slice(0, -1))) return h;
      } else if (m === mime) {
        return h;
      }
    }
  }
  return null;
}

// Files picked from iCloud Drive / Google Drive / Photos on mobile arrive as
// `content://` handles, not local blobs. Reading them can throw (permission
// revoked between picker-close and read) or resolve with an empty string
// (provider hasn't materialized the bytes yet). Force a read into memory and
// re-wrap as a plain File so downstream `file.text()` / `file.arrayBuffer()`
// calls always work.
async function materializeFile(file) {
  try {
    const buf = await file.arrayBuffer();
    if (buf.byteLength > 0 || file.size === 0) {
      return new File([buf], file.name, { type: file.type || '' });
    }
  } catch {
    /* fall through to retry */
  }
  await new Promise((r) => setTimeout(r, 120));
  const buf = await file.arrayBuffer();
  return new File([buf], file.name, { type: file.type || '' });
}


// Prism-highlights fenced code in a rendered Markdown preview. The same
// .prism-theme colours are what the DOCX export copies, so preview == output.
async function highlightMarkdown(host) {
  const root = host.querySelector('.md-render');
  if (!root) return;
  root.classList.add('prism-theme');
  const blocks = [...root.querySelectorAll('pre code')];
  const langs = blocks
    .map((el) => (el.className.match(/language-([\w+#.-]+)/) || [])[1])
    .filter((l) => l && l !== 'txt');
  try {
    await ensurePrism(langs);
  } catch {
    return;
  }
  if (!window.Prism) return;
  blocks.forEach((el) => {
    if (el.dataset.highlighted === '1') return;
    window.Prism.highlightElement(el);
    el.dataset.highlighted = '1';
  });
}

// One place that knows how to draw a document, so open / live-edit / view
// toggle all agree. HTML can be shown as source (default, safe) or rendered
// inside a script-less sandboxed iframe.
async function renderInto(handler, file, host, ctx, htmlView) {
  if (handler.id === 'html' && htmlView === 'rendered') {
    const text = await file.text();
    const frame = document.createElement('iframe');
    frame.className = 'html-preview-frame';
    frame.title = 'Rendered HTML preview';
    frame.setAttribute('sandbox', 'allow-same-origin'); // no scripts
    frame.addEventListener('load', () => {
      try {
        const d = frame.contentDocument;
        if (d) frame.style.height = Math.max(400, d.documentElement.scrollHeight) + 'px';
      } catch {
        /* cross-origin: keep CSS min-height */
      }
    });
    frame.srcdoc = text;
    host.innerHTML = '';
    host.appendChild(frame);
    return { title: file.name, status: 'Rendered preview (HTML)' };
  }
  const result = (await handler.render(file, host, ctx)) || {};
  if (handler.markdownLike) await highlightMarkdown(host);
  return result;
}

// Text-based formats the user can switch between ("Format") or start from ("New").
const TEXT_FORMATS = FORMAT_REGISTRY.filter((h) => h.textBased);

const NEW_ITEMS = [
  { key: 'md', title: 'Markdown', ext: 'md', hint: 'Headings, lists, code, tables', text: '# Untitled\n\n' },
  { key: 'tex', title: 'LaTeX', ext: 'tex', hint: 'Papers, maths, previewed as you type', text: '\\documentclass{article}\n\\begin{document}\n\n\\section{Untitled}\n\n\\end{document}\n' },
  { key: 'txt', title: 'Plain text', ext: 'txt', hint: 'Notes, logs, anything', text: '' },
  { key: 'csv', title: 'CSV table', ext: 'csv', hint: 'Comma-separated values', text: 'column1,column2\n' },
  { key: 'tsv', title: 'TSV table', ext: 'tsv', hint: 'Tab-separated values', text: 'column1\tcolumn2\n' },
  { key: 'json', title: 'JSON', ext: 'json', hint: 'Structured data', text: '{\n  \n}\n' },
  { key: 'html', title: 'HTML page', ext: 'html', hint: 'Starts with a rendered preview', view: 'rendered',
    text: '<!doctype html>\n<html lang="en">\n<head>\n  <meta charset="utf-8">\n  <title>Untitled</title>\n</head>\n<body>\n  <h1>Untitled</h1>\n  <p></p>\n</body>\n</html>\n' },
  { key: 'yaml', title: 'YAML', ext: 'yaml', hint: 'Config files', text: '' },
  { separator: true },
  { key: 'showcase', title: 'Markdown showcase', ext: 'md', hint: 'Maths, diagrams, footnotes, callouts, tables...', text: SHOWCASE_MARKDOWN, name: 'showcase' },
  { key: 'paper', title: 'LaTeX sample paper', ext: 'tex', hint: 'Sections, equations, lists, bibliography', text: SAMPLE_LATEX, name: 'paper' },
  { key: 'sample', title: 'Markdown sample', ext: 'md', hint: 'Headings, lists, code and a table to play with', text: SAMPLE_MARKDOWN, name: 'sample' },
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Small dropdown used by the toolbar (New, Convert). Items are
// { key, title, ext?, hint? } or { separator: true }.
function ToolbarMenu({ id, label, title, disabled, items, onPick }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e) => {
      if (ref.current && !ref.current.contains(e.target)) setOpen(false);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div className="toolbar-menu" ref={ref}>
      <button
        id={id}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        title={title}
        onClick={() => setOpen((o) => !o)}
      >
        {label} <span className="caret">▾</span>
      </button>
      {open && !disabled && (
        <ul className="toolbar-menu-list" role="menu">
          {items.map((it, i) =>
            it.separator ? (
              <li key={`sep${i}`} className="toolbar-menu-sep" role="separator" />
            ) : (
              <li key={it.key} role="none">
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setOpen(false);
                    onPick(it);
                  }}
                >
                  <span className="toolbar-menu-title">
                    {it.title} {it.ext && <code>.{it.ext.replace(/^\./, '')}</code>}
                  </span>
                  {it.hint && <span className="toolbar-menu-hint">{it.hint}</span>}
                </button>
              </li>
            )
          )}
        </ul>
      )}
    </div>
  );
}

export default function Document() {
  const { openModal } = useModal();
  // Mobile detection: iOS Safari can't read images from the clipboard
  // (no navigator.clipboard.read) and needs the file input to be laid out
  // (see document.css). Touch devices in general prefer paste via the
  // editor textarea over the toolbar button.
  const isIOS = /iP(hone|ad|od)/.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isTouch = typeof window !== 'undefined'
    && window.matchMedia?.('(pointer: coarse)').matches;
  const hostRef = useRef(null);
  const currentFileRef = useRef(null);
  const xlsxRendererRef = useRef(null);
  const mergePickerRef = useRef(null);

  const [dropzoneVisible, setDropzoneVisible] = useState(true);
  const [dragOver, setDragOver] = useState(false);
  const [viewerActive, setViewerActive] = useState(false);
  const [fileMetaVisible, setFileMetaVisible] = useState(false);
  const [fileName, setFileName] = useState('');
  const [fileTypeLabel, setFileTypeLabel] = useState('');
  const [statusText, setStatusText] = useState('');
  const [errorText, setErrorText] = useState(null);
  const [saveDisabled, setSaveDisabled] = useState(true);
  const [overlay, setOverlay] = useState({ show: false, text: 'Loading…', done: false });
  const [dirty, setDirty] = useState(false);

  // Live edit/preview split (only ever enabled for handler.textBased formats).
  const [activeHandler, setActiveHandler] = useState(null);
  const [editMode, setEditMode] = useState(false);
  const [editText, setEditText] = useState('');
  const [editorWidth, setEditorWidth] = useState(null); // null = CSS default
  const [resizing, setResizing] = useState(false);
  const [htmlView, setHtmlView] = useState('source'); // 'source' | 'rendered'
  const editorPaneRef = useRef(null);
  const editorTextRef = useRef(null);
  const viewerAreaRef = useRef(null);

  // Always-fresh mirrors for handlers that outlive a render (global key /
  // drop listeners, async paste, Save while the edit debounce is pending).
  const fileNameRef = useRef('');
  const editTextValueRef = useRef('');
  const editModeRef = useRef(false);
  const handlerRef = useRef(null);
  const openFileRef = useRef(null);
  const saveRef = useRef(null);
  fileNameRef.current = fileName;
  editTextValueRef.current = editText;
  editModeRef.current = editMode;
  handlerRef.current = activeHandler;

  const conversions = activeHandler
    ? getConversions(activeHandler.id, fileExt(fileName))
    : [];

  // Whole-page drag & drop (listens on `document`, so dropping anywhere works).
  useEffect(() => {
    function onDragOver(e) {
      if (!e.dataTransfer) return; // touch "drag" has no dataTransfer; don't eat long-press
      e.preventDefault();
      setDragOver(true);
    }
    function onDragLeave(e) {
      if (!e.dataTransfer) return;
      e.preventDefault();
      setDragOver(false);
    }
    function onDrop(e) {
      e.preventDefault();
      setDragOver(false);
      const f = e.dataTransfer.files[0];
      if (f) openFileRef.current(f);
    }
    document.addEventListener('dragenter', onDragOver);
    document.addEventListener('dragover', onDragOver);
    document.addEventListener('dragleave', onDragLeave);
    document.addEventListener('drop', onDrop);
    return () => {
      document.removeEventListener('dragenter', onDragOver);
      document.removeEventListener('dragover', onDragOver);
      document.removeEventListener('dragleave', onDragLeave);
      document.removeEventListener('drop', onDrop);
    };
  }, []);

  // The site navbar is position: fixed, so the sticky toolbar has to stick
  // below it. Publish the navbar's real height (it changes on phones).
  useEffect(() => {
    const setNavHeight = () => {
      const nav = document.querySelector('.navbar');
      document.documentElement.style.setProperty('--nav-h', `${nav ? nav.offsetHeight : 0}px`);
    };
    setNavHeight();
    window.addEventListener('resize', setNavHeight);
    return () => {
      window.removeEventListener('resize', setNavHeight);
      document.documentElement.style.removeProperty('--nav-h');
    };
  }, []);

  // Ctrl/Cmd+S saves the document instead of the browser's "Save page as…".
  useEffect(() => {
    function onKeyDown(e) {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 's') {
        e.preventDefault();
        saveRef.current();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Don't silently lose edits: tab close / reload, in-app navigation,
  // Back button, and the navbar's new-version reload all ask first.
  useUnsavedGuard('document', dirty);

  useEffect(() => {
    return () => {
      document.title = 'Stupid Webpage';
    };
  }, []);

  function resetViewer() {
    if (dirty && !window.confirm('Discard unsaved changes?')) return;
    if (hostRef.current) {
      hostRef.current.innerHTML = '';
      hostRef.current.onclick = null;
    }
    setViewerActive(false);
    setDropzoneVisible(true);
    setFileMetaVisible(false);
    setSaveDisabled(true);
    setStatusText('');
    setErrorText(null);
    xlsxRendererRef.current = null;
    currentFileRef.current = null;
    // Reset always closes the editor — there's nothing left to edit.
    setEditMode(false);
    setEditText('');
    setActiveHandler(null);
    setEditorWidth(null);
    setFileName('');
    setHtmlView('source');
    setDirty(false);
    document.title = 'Universal Document Viewer';
  }

  // The document as it is *right now*: edited text (even if the live-preview
  // debounce hasn't fired yet) under the possibly-renamed file name.
  function getCurrentFile() {
    const f = currentFileRef.current;
    if (!f) return null;
    const name = (fileNameRef.current || '').trim() || f.name || 'document';
    if (editModeRef.current && handlerRef.current?.textBased) {
      return new File([editTextValueRef.current], name, { type: f.type });
    }
    return name === f.name ? f : new File([f], name, { type: f.type });
  }

  function saveFile() {
    const file = getCurrentFile();
    if (!file) {
      setStatusText('Nothing to save yet — open or paste a document first');
      return;
    }
    downloadBlob(file, file.name);
    setDirty(false);
    setStatusText(`Saved ${file.name}`);
  }
  saveRef.current = saveFile;

  /**
   * @param {File} file
   * @param {{ edit?: boolean, htmlView?: 'source'|'rendered', quiet?: boolean }} [opts]
   *   edit: open straight into the editor (text-based formats only).
   *   quiet: caller owns the loading overlay (used by conversions).
   * @returns {Promise<boolean>} whether the file was opened
   */
  async function openFile(file, opts = {}) {
    setErrorText(null);
    try {
      file = await materializeFile(file);
    } catch (err) {
      setErrorText(
        `Could not read "${file.name}".\n\n` +
          `This often happens with files opened from iCloud Drive / Google Drive / Photos on mobile. ` +
          `Try copying the file into the Files app (or tapping "Download" first), then re-open.\n\n` +
          `(${err.message || err})`
      );
      return false;
    }
    const handler = detectHandler(file);
    if (!handler) {
      setErrorText(
        `Unsupported file type: ${file.name}\n\n` +
          `Supported: ${FORMAT_REGISTRY.flatMap((h) => h.extensions || []).join(', ')}` +
          (file.name.includes('.')
            ? ''
            : '\n\nThis file has no extension, so its type could not be determined. ' +
              'Try renaming it with the right extension (e.g. ".md", ".docx").')
      );
      return false;
    }
    // Opening another document replaces the current one. Conversions
    // reopen the same document transformed (quiet) and must not ask.
    if (dirty && !opts.quiet && !window.confirm('Discard unsaved changes?')) return false;
    const view = opts.htmlView || 'source';

    setFileName(file.name);
    fileNameRef.current = file.name;
    setFileTypeLabel(handler.id.toUpperCase());
    setFileMetaVisible(true);
    setDropzoneVisible(false);
    if (hostRef.current) hostRef.current.innerHTML = '';
    setViewerActive(true);
    currentFileRef.current = file;
    setSaveDisabled(false);
    setDirty(false);
    setHtmlView(view);
    xlsxRendererRef.current = null;
    setActiveHandler(handler);
    handlerRef.current = handler;

    // Not text-based → editor (if open) closes. Text-based + editor already
    // open (or asked for) → load this file's text so editing continues.
    if (!handler.textBased) {
      setEditMode(false);
      setEditText('');
    } else if (opts.edit || editModeRef.current) {
      try {
        setEditText(await file.text());
      } catch {
        setEditText('');
      }
      if (opts.edit) setEditMode(true);
    }

    const ctx = {
      setStatus: (s) => setStatusText(s),
      onXlsxReady: (r) => {
        xlsxRendererRef.current = r;
      },
    };

    try {
      if (!opts.quiet) setOverlay({ show: true, text: `Loading ${handler.label}…`, done: false });
      const result = await renderInto(handler, file, hostRef.current, ctx, view);
      document.title = result.title || file.name;
      setStatusText(result.status || 'Loaded');
      return true;
    } catch (err) {
      console.error(err);
      setErrorText(err.message || String(err));
      setStatusText('Error');
      if (hostRef.current) hostRef.current.innerHTML = '';
      setViewerActive(false);
      setDropzoneVisible(true);
      setSaveDisabled(true);
      currentFileRef.current = null;
      return false;
    } finally {
      if (!opts.quiet) setOverlay((prev) => ({ ...prev, show: false }));
    }
  }
  openFileRef.current = openFile;

  // Clipboard text → a new (virtual) .md document, straight into the editor.
  // If the clipboard only holds an image, it becomes an image inside a new
  // Markdown document instead.
  async function pasteFromClipboard() {
    if (!navigator.clipboard?.readText) {
      openModal('Clipboard unavailable', "This browser won't let the page read the clipboard. Try Ctrl/Cmd+V inside the editor, or open a file instead.");
      return;
    }
    let text = '';
    let permissionError = null;
    try {
      text = await navigator.clipboard.readText();
    } catch (err) {
      permissionError = err;
    }
    if (!text) {
      const img = await readClipboardImage();
      if (img) {
        try {
          const dataUrl = await blobToDataUrl(img);
          const dims = await getImageDimensions(dataUrl).catch(() => null);
          const alt = dims ? `pasted-${dims.width}x${dims.height}` : 'pasted-image';
          await openFile(new File([`![${alt}](${dataUrl})\n`], 'clipboard.md', { type: 'text/markdown' }), { edit: true });
          setDirty(true);
        } catch (err) {
          openModal('Paste failed', err?.message || String(err));
        }
        return;
      }
      if (permissionError) {
        openModal(
          'Clipboard unavailable',
          isIOS
            ? "On iPhone/iPad, Safari won't let a web page read images from the clipboard at all, " +
              "and reading text needs an 'Allow Paste?' prompt that's easy to miss.\n\n" +
              "Instead: tap New → Markdown, then long-press in the editor and choose Paste."
            : "Your browser blocked clipboard access. Grant permission when prompted, or long-press in the editor and choose Paste."
        );
      } else {
        openModal(
          'Clipboard is empty',
          isIOS
            ? 'Safari only lets us read text from the clipboard, and it was empty. ' +
              'If you copied an image, use New → Markdown and long-press in the editor to paste instead.'
            : 'There was no text or image on the clipboard to paste.'
        );
      }
      return;
    }
    await openFile(new File([text], 'clipboard.md', { type: 'text/markdown' }), { edit: true });
    setDirty(true);
  }

  // Start a blank document of the chosen format, straight in the editor.
  function newDocument(item) {
    const mime = TEXT_FORMATS.find((h) => h.extensions?.includes(item.ext))?.mimeTypes?.[0] || 'text/plain';
    openFile(new File([item.text], `${item.name || 'untitled'}.${item.ext}`, { type: mime }), {
      edit: true,
      htmlView: item.view,
    });
  }

  // Re-interpret the same text as another text format. The data is untouched;
  // only the handler (preview), the badge and the file extension change.
  async function changeFormat(id) {
    const handler = TEXT_FORMATS.find((h) => h.id === id);
    const cur = getCurrentFile();
    if (!handler || !cur || handler.id === handlerRef.current?.id) return;
    const ext = fileExt(cur.name);
    const name = handler.extensions.includes(ext)
      ? cur.name
      : `${baseName(cur.name) || 'document'}.${handler.extensions[0]}`;
    const next = new File([cur], name, { type: handler.mimeTypes?.[0] || 'text/plain' });

    currentFileRef.current = next;
    fileNameRef.current = name;
    handlerRef.current = handler;
    setFileName(name);
    setFileTypeLabel(handler.id.toUpperCase());
    setActiveHandler(handler);
    setHtmlView('source');
    setDirty(true);
    setErrorText(null);
    if (!hostRef.current) return;
    hostRef.current.innerHTML = '';
    try {
      const result = await renderInto(handler, next, hostRef.current, { setStatus: setStatusText, onXlsxReady: () => {} }, 'source');
      document.title = result.title || name;
      setStatusText(`Now viewed as ${handler.label} — text unchanged`);
    } catch (err) {
      console.error(err);
      setErrorText(err.message || String(err));
    }
  }

  // ─── Convert ────────────────────────────────────────────────────────────
  // Progress is shown in the loading overlay; it closes by itself when the
  // conversion finishes. A modal only appears if something goes wrong.
  async function runConversion(target) {
    const file = getCurrentFile();
    if (!file) return;
    if (target.id === 'merge-docx') {
      // Needs a second document first; handleMergePickerChange does the rest.
      mergePickerRef.current?.click();
      return;
    }
    const base = baseName(file.name) || 'document';
    const progress = (text) => setOverlay({ show: true, text, done: false });
    const finish = async (text, ms = 900) => {
      setOverlay({ show: true, text, done: true });
      await sleep(ms);
      setOverlay((prev) => ({ ...prev, show: false, done: false }));
    };
    const reopen = async (f, opts) => {
      if (!(await openFile(f, { ...opts, quiet: true }))) {
        throw new Error('The converted document could not be opened.');
      }
    };

    progress(`Reading ${file.name}…`);
    try {
      const fromTex = handlerRef.current?.id === 'tex';
      if (target.id === 'md' && fromTex) {
        progress('Converting LaTeX to Markdown…');
        const markdown = texToMarkdownText(await file.text());
        await reopen(new File([markdown], `${base}.md`, { type: 'text/markdown' }), { edit: true });
        setDirty(true);
        await finish('Converted to Markdown (approximate)', 1400);
      } else if (target.id === 'docx') {
        const text = await file.text();
        progress('Building Word document…');
        const blob = await markdownToDocxBlob(text);
        downloadBlob(blob, `${base}.docx`);
        await finish(`Downloaded ${base}.docx`);
      } else if (target.id === 'md') {
        progress('Extracting Markdown…');
        const { markdown, lossy } = await docxToMarkdown(file);
        await reopen(new File([markdown], `${base}.md`, { type: 'text/markdown' }), { edit: true });
        setDirty(true);
        if (lossy) {
          setStatusText('Approximate import — this DOCX was not made by this tool, so formatting may differ');
          await finish('Converted approximately (not made by this tool)', 1800);
        } else {
          await finish('Restored the original Markdown');
        }
      } else if (target.id === 'html') {
        progress(`Converting ${fileTypeLabel} to HTML…`);
        const source = fromTex
          ? new File([texToMarkdownText(await file.text())], `${base}.md`, { type: 'text/markdown' })
          : file;
        const { page, kind, chars } = await documentToHtmlPage(source, base);
        await reopen(new File([page], `${base}.html`, { type: 'text/html' }), { edit: true, htmlView: 'rendered' });
        setDirty(true);
        setStatusText(`Converted from ${String(kind).toUpperCase()} — ${chars.toLocaleString()} characters of HTML`);
        await finish('Converted to HTML');
      }
    } catch (err) {
      console.error(err);
      setOverlay((prev) => ({ ...prev, show: false, done: false }));
      openModal('Conversion failed', err.message || String(err));
    }
  }

  // ─── Live edit/preview ────────────────────────────────────────────────
  async function toggleEditMode() {
    if (editMode) {
      closeEditMode();
      return;
    }
    if (!activeHandler?.textBased || !currentFileRef.current) return;
    try {
      setEditText(await currentFileRef.current.text());
      setEditMode(true);
    } catch (err) {
      console.error(err);
      setErrorText(err?.message || String(err));
    }
  }

  function closeEditMode() {
    // Commit the latest text first so a pending debounce can't drop edits.
    const f = currentFileRef.current;
    if (f && handlerRef.current?.textBased) {
      currentFileRef.current = new File([editTextValueRef.current], f.name, { type: f.type });
    }
    setEditMode(false);
  }

  function updateEditText(next) {
    setEditText(next);
    setDirty(true);
  }

  // Tab inserts two spaces (Shift+Tab still moves focus out of the editor).
  function handleEditorKeyDown(e) {
    if (e.key !== 'Tab' || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
    e.preventDefault();
    const el = e.target;
    const start = el.selectionStart;
    const end = el.selectionEnd;
    updateEditText(el.value.slice(0, start) + '  ' + el.value.slice(end));
    requestAnimationFrame(() => {
      el.selectionStart = el.selectionEnd = start + 2;
    });
  }

  // Pasting an image into a Markdown (or HTML) document inlines it as a
  // data URL at the cursor. Anything else pastes normally.
  function handleEditorPaste(e) {
    const id = handlerRef.current?.id;
    if (id !== 'md' && id !== 'html' && id !== 'tex') return;
    const img = readClipboardImageFromEvent(e);
    if (!img) return;
    e.preventDefault();

    const el = editorTextRef.current || e.target;
    const start = el.selectionStart ?? el.value.length;
    const end = el.selectionEnd ?? start;

    blobToDataUrl(img)
      .then(async (dataUrl) => {
        const dims = await getImageDimensions(dataUrl).catch(() => null);
        const alt = dims ? `pasted-${dims.width}x${dims.height}` : 'pasted-image';
        const snippet = id === 'html' ? `<img src="${dataUrl}" alt="${alt}">` : `![${alt}](${dataUrl})`;
        const cur = editTextValueRef.current;
        const s = Math.min(start, cur.length);
        const en = Math.min(end, cur.length);
        updateEditText(cur.slice(0, s) + snippet + cur.slice(en));
        const pos = s + snippet.length;
        requestAnimationFrame(() => {
          const t = editorTextRef.current;
          if (!t) return;
          t.focus();
          t.selectionStart = t.selectionEnd = pos;
        });
      })
      .catch((err) => {
        console.error(err);
        openModal('Paste failed', err.message || String(err));
      });
  }

  // Drag-to-resize the editor pane by its right edge.
  function startEditorResize(e) {
    e.preventDefault();
    const container = viewerAreaRef.current;
    const pane = editorPaneRef.current;
    if (!container || !pane) return;
    setResizing(true);
    const containerRect = container.getBoundingClientRect();
    const paneLeft = pane.getBoundingClientRect().left;
    const move = (moveEvent) => {
      const clientX = moveEvent.touches ? moveEvent.touches[0].clientX : moveEvent.clientX;
      const min = 260;
      const max = Math.max(min, containerRect.right - paneLeft - 260);
      setEditorWidth(Math.min(max, Math.max(min, clientX - paneLeft)));
    };
    const stop = () => {
      setResizing(false);
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', stop);
      window.removeEventListener('touchmove', move);
      window.removeEventListener('touchend', stop);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', stop);
    window.addEventListener('touchmove', move);
    window.addEventListener('touchend', stop);
  }

  // Re-render the preview from the edited text (debounced) and keep the
  // underlying file in sync so Save exports the edited content.
  useEffect(() => {
    if (!editMode || !activeHandler || !currentFileRef.current) return;
    const t = setTimeout(async () => {
      const baseFile = currentFileRef.current;
      if (!baseFile) return;
      const updated = new File([editText], baseFile.name, { type: baseFile.type });
      currentFileRef.current = updated;
      setSaveDisabled(false);
      if (!hostRef.current) return;
      hostRef.current.innerHTML = '';
      try {
        const result = await renderInto(
          activeHandler,
          updated,
          hostRef.current,
          { setStatus: setStatusText, onXlsxReady: () => {} },
          htmlView
        );
        setStatusText(result.status || 'Updated');
        setErrorText(null);
      } catch (err) {
        setErrorText(err.message || String(err));
      }
    }, 200);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editText, editMode, activeHandler, htmlView]);

  // Source ⇄ Rendered toggle for HTML when the editor is closed (the effect
  // above covers it while the editor is open).
  useEffect(() => {
    const f = currentFileRef.current;
    if (editMode || !f || activeHandler?.id !== 'html' || !hostRef.current) return;
    renderInto(activeHandler, f, hostRef.current, {}, htmlView)
      .then((r) => setStatusText(r.status || ''))
      .catch((err) => setErrorText(err.message || String(err)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [htmlView]);

  // Tab-switching delegation for the *modern* XLSX renderer.
  async function handleHostClick(e) {
    const btn = e.target.closest('#xlsx-tabs button');
    if (!btn || !xlsxRendererRef.current) return;
    const idx = parseInt(btn.dataset.idx, 10);
    hostRef.current.querySelectorAll('#xlsx-tabs button').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    const sheetEl = hostRef.current.querySelector('#xlsx-sheet');
    if (sheetEl) sheetEl.innerHTML = await xlsxRendererRef.current.getSheetHtml(idx);
  }

  function handleFilePickerChange(e) {
    const f = e.target.files[0];
    if (f) openFile(f);
    e.target.value = '';
  }

  // Convert → "Merge with another DOCX…": the open document is the top
  // half, the picked file is appended below it, result downloads.
  async function handleMergePickerChange(e) {
    const second = e.target.files[0];
    e.target.value = '';
    const first = getCurrentFile();
    if (!second || !first) return;
    const outName = `${baseName(first.name) || 'document'}-merged.docx`;
    setOverlay({ show: true, text: `Merging ${second.name} below ${first.name}…`, done: false });
    try {
      const blob = await mergeDocxFiles(first, second);
      downloadBlob(blob, outName);
      setStatusText(`Merged ${first.name} + ${second.name} → ${outName}`);
      setOverlay({ show: true, text: `Downloaded ${outName}`, done: true });
      await sleep(900);
    } catch (err) {
      console.error(err);
      openModal('Merge failed', err.message || String(err));
    } finally {
      setOverlay((prev) => ({ ...prev, show: false, done: false }));
    }
  }

  return (
    <>
      <div id="toolbar">
        <div className="toolbar-inner">
          <div className="brand">
            📄 <span>Docs</span>
          </div>
          <label className="btn" htmlFor="filePicker">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M17 8l-5-5-5 5M12 3v12" />
            </svg>
            Open file
          </label>
          <input type="file" id="filePicker" onChange={handleFilePickerChange} />
          <input
            type="file"
            ref={mergePickerRef}
            accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            style={{ display: 'none' }}
            onChange={handleMergePickerChange}
            aria-label="Second DOCX document to append below the open one"
          />
          {!isIOS && (
            <button id="pasteBtn" title="Paste clipboard text (or image) as a new document and start editing it" onClick={pasteFromClipboard}>
              📋 Paste as text
            </button>
          )}
          <ToolbarMenu
            id="newBtn"
            label="＋ New"
            title="Start a new document and edit it right away"
            items={NEW_ITEMS}
            onPick={newDocument}
          />
          <ToolbarMenu
            id="convertBtn"
            label="⇄ Convert"
            disabled={conversions.length === 0}
            title={
              !activeHandler
                ? 'Open a document to see what it can be converted to'
                : conversions.length === 0
                  ? `No conversions available for ${fileTypeLabel} yet`
                  : 'Convert this document to another format'
            }
            items={conversions.map((t) => ({
              key: t.id,
              title: t.id === 'merge-docx' ? t.label : `${fileTypeLabel} → ${t.label}`,
              ext: t.ext,
              hint: t.hint,
              target: t,
            }))}
            onPick={(it) => runConversion(it.target)}
          />
          {activeHandler?.textBased && (
            <label className="format-select" title="Change how this text is read and previewed. The text itself is not changed; the file extension follows the format.">
              <span>Format</span>
              <select id="formatSelect" value={activeHandler.id} onChange={(e) => changeFormat(e.target.value)}>
                {TEXT_FORMATS.map((h) => (
                  <option key={h.id} value={h.id}>
                    {h.label}
                  </option>
                ))}
              </select>
            </label>
          )}

          <button id="saveBtn" disabled={saveDisabled} title="Save file to disk (Ctrl+S)" onClick={saveFile}>
            💾 Save
          </button>
          <button
            id="editBtn"
            className={editMode ? 'active' : ''}
            disabled={!activeHandler?.textBased}
            title={
              activeHandler?.textBased
                ? editMode
                  ? 'Close the editor'
                  : 'Edit this document'
                : 'Editing is only available for text-based documents (Markdown, LaTeX, TXT, JSON, CSV, HTML)'
            }
            onClick={toggleEditMode}
          >
            {editMode ? '✕ Close edit' : '✏️ Edit'}
          </button>
          {activeHandler?.id === 'html' && (
            <button
              id="viewToggleBtn"
              title="Switch between the HTML source and a rendered preview"
              onClick={() => setHtmlView((v) => (v === 'rendered' ? 'source' : 'rendered'))}
            >
              {htmlView === 'rendered' ? '</> Source' : '👁 Rendered'}
            </button>
          )}
          <button id="reloadBtn" title="Reset" onClick={resetViewer}>
            ↺ Reset
          </button>
          <div className="file-info">
            <div id="fileMeta" style={{ display: fileMetaVisible ? 'flex' : 'none' }}>
              <span className="badge" id="fileType">
                {fileTypeLabel || '—'}
              </span>
              <input
                id="fileName"
                value={fileName}
                onChange={(e) => { setFileName(e.target.value); setDirty(true); }}
                onKeyDown={(e) => e.key === 'Enter' && e.target.blur()}
                title="File name — used when saving and converting (click to rename)"
                aria-label="File name"
                spellCheck="false"
              />
              {dirty && (
                <span className="dirty-dot" title="Unsaved changes" aria-label="Unsaved changes">
                  ●
                </span>
              )}
            </div>
            <div id="status" title={statusText}>
              {statusText}
            </div>
          </div>
        </div>
      </div>

      <div id="dropzone" className={dragOver ? 'dragover' : ''} style={{ display: dropzoneVisible ? 'block' : 'none' }}>
        <h2>📄 Drop a document to view, edit or convert it</h2>
        <p>
          Or click <strong>Open file</strong> above, <strong>Paste as text</strong> to start from your clipboard, or
          start from scratch with <strong>New</strong>.
        </p>
        {isTouch && (
          <p className="formats" style={{ fontSize: 12 }}>
            On mobile: to paste, tap <strong>New → Markdown</strong>, then long-press in the editor and choose Paste.
            The OS handles it natively, which the toolbar button cannot do on iOS.
          </p>
        )}
        <p className="formats">
          <code>PDF</code> <code>DOCX</code> <code>DOC</code> <code>XLSX</code> <code>XLS</code> <code>CSV</code>{' '}
          <code>RTF</code> <code>ODT</code> <code>ODS</code> <code>ODP</code> <code>TXT</code> <code>JSON</code>{' '}
          <code>MD</code> <code>HTML</code> <code>PNG</code> <code>JPG</code> <code>WEBP</code> <code>GIF</code>{' '}
          <code>BMP</code> <code>SVG</code> <code>AVIF</code> <code>HEIC</code> …
          <br />
          <small>All processing happens in your browser. Nothing is uploaded.</small>
        </p>
      </div>

      <div id="error" style={{ display: errorText ? 'block' : 'none' }}>
        {errorText}
      </div>

      <div
        id="viewerArea"
        ref={viewerAreaRef}
        className={`${editMode ? 'edit-mode' : ''} ${resizing ? 'resizing' : ''}`.trim()}
      >
        {editMode && (
          <div
            id="editorPane"
            ref={editorPaneRef}
            style={editorWidth ? { flex: `0 0 ${editorWidth}px`, maxWidth: editorWidth } : undefined}
          >
            <div className="editor-head">
              <span>✏️ Editing — {fileName}</span>
              <span className="editor-meta">{editText.length.toLocaleString()} chars</span>
              <button className="editor-close" onClick={closeEditMode} title="Close editor">
                ✕ Close
              </button>
            </div>
            <textarea
              id="editorText"
              ref={editorTextRef}
              value={editText}
              onChange={(e) => updateEditText(e.target.value)}
              onKeyDown={handleEditorKeyDown}
              onPaste={handleEditorPaste}
              spellCheck="false"
              autoCapitalize="off"
              autoCorrect="off"
            />
            <div
              className={`editor-resize-handle${resizing ? ' dragging' : ''}`}
              onMouseDown={startEditorResize}
              onTouchStart={startEditorResize}
              title="Drag to resize"
            />
          </div>
        )}
        <div id="viewer" className={viewerActive ? 'active' : ''} ref={hostRef} onClick={handleHostClick} />
      </div>

      <div id="loading-overlay" className={overlay.show ? 'show' : ''}>
        <div className="box">
          {overlay.done ? <div className="check">✓</div> : <div className="spinner" />}
          <div id="loadingText">{overlay.text}</div>
        </div>
      </div>
    </>
  );
}
