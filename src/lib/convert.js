import { convertMarkdownToDocx, ensureDeps, ensurePrism, detectLanguagesInMarkdown, tokenizeRenderedCode } from './md2docx.js';
import { extractDocumentToHtml, wrapHtmlPage } from './docToHtml.js';

/* Starter document for the "Sample" button. */
export const SAMPLE_MARKDOWN = `# Hello, world

This is a **bold** word, an *italic* one, a ~~struck-through~~ one, and some \`inline code\`.

## Lists

- First item
- Second item
  - Nested one
  - Nested two

1. One
2. Two
3. Three

## Code

\`\`\`js
function greet(name) {
  const greeting = "Hello, " + name + "!";
  console.log(greeting);
  return greeting;
}
\`\`\`

\`\`\`python
def add(a, b):
    return a + b
\`\`\`

## Table

| Name | Role  | Score |
| ---- | :---: | ----: |
| Ada  | Math  |    99 |
| Alan | Code  |    95 |

> A wise quote, once said.

[Learn more](https://example.com)

---

Done.
`;

/* ── Script loader (mammoth + turndown are only needed for foreign .docx) ── */

const MAMMOTH_URL = 'https://cdnjs.cloudflare.com/ajax/libs/mammoth/1.8.0/mammoth.browser.min.js';
const TURNDOWN_URL = 'https://cdnjs.cloudflare.com/ajax/libs/turndown/7.1.2/turndown.min.js';

const _scripts = new Map();
function loadScript(url) {
  if (_scripts.has(url)) return _scripts.get(url);
  const p = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = url;
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => {
      _scripts.delete(url); // allow a retry after a network hiccup
      reject(new Error(`Failed to load ${url}`));
    };
    document.head.appendChild(s);
  });
  _scripts.set(url, p);
  return p;
}

/* ── Small helpers ─────────────────────────────────────────────────────── */

export function fileExt(name) {
  const n = String(name || '').toLowerCase();
  return n.includes('.') ? n.split('.').pop() : '';
}

export function baseName(name) {
  return String(name || '').replace(/\.[^.]+$/, '');
}

export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/* ── What can the open document be converted to? ───────────────────────── */

const TO_DOCX = {
  id: 'docx',
  label: 'Word document',
  ext: '.docx',
  hint: 'Real .docx with highlighted code, tables and images',
};
const TO_MD = {
  id: 'md',
  label: 'Markdown',
  ext: '.md',
  hint: 'Editable text; exact original if this tool made the file',
};
const TO_HTML = {
  id: 'html',
  label: 'HTML page',
  ext: '.html',
  hint: 'Standalone, self-styled page you can edit',
};
const TO_MERGED_DOCX = {
  id: 'merge-docx',
  label: 'Merge with another DOCX…',
  ext: '.docx',
  hint: 'Pick a second Word document; it is appended below this one',
};

/** @returns {Array<{id: string, label: string, ext: string, hint: string}>} */
export function getConversions(handlerId, ext) {
  switch (handlerId) {
    case 'md':
      return [TO_DOCX, TO_HTML];
    case 'tex':
      return [TO_MD, TO_HTML];
    case 'docx':
      return [TO_MD, TO_HTML, TO_MERGED_DOCX];
    case 'odf':
      return ext === 'odt' || ext === 'fodt' ? [TO_HTML] : [];
    case 'csv':
    case 'json':
    case 'txt':
    case 'html':
      return [TO_HTML];
    default:
      return [];
  }
}

/* ── Conversions ───────────────────────────────────────────────────────── */

/** Markdown text → DOCX Blob (syntax highlighting copied from Prism). */
export async function markdownToDocxBlob(md) {
  await ensurePrism(detectLanguagesInMarkdown(md));
  return convertMarkdownToDocx(md, { highlight: tokenizeRenderedCode });
}

/**
 * DOCX → Markdown. If the file was written by markdownToDocxBlob the exact
 * source is embedded and returned untouched; otherwise it goes through
 * mammoth + turndown and `lossy` is true.
 * @returns {Promise<{ markdown: string, lossy: boolean }>}
 */
export async function docxToMarkdown(file) {
  await ensureDeps();
  const zip = await window.JSZip.loadAsync(await file.arrayBuffer());
  const part = zip.file('word/source_markdown.md');
  if (part) return { markdown: await part.async('string'), lossy: false };

  await Promise.all([loadScript(MAMMOTH_URL), loadScript(TURNDOWN_URL)]);
  const arrayBuffer = await file.arrayBuffer();
  const { value: html } = await window.mammoth.convertToHtml({ arrayBuffer });

  const td = new window.TurndownService({
    headingStyle: 'atx',
    codeBlockStyle: 'fenced',
    bulletListMarker: '-',
  });
  td.keep(['table', 'thead', 'tbody', 'tr', 'th', 'td']);
  return { markdown: td.turndown(html), lossy: true };
}

/**
 * Any supported document → a complete standalone HTML page (string).
 * @returns {Promise<{ page: string, kind: string, chars: number }>}
 */
export async function documentToHtmlPage(file, title) {
  await ensureDeps(); // guarantees window.JSZip for docx/odt
  const { html, kind } = await extractDocumentToHtml(file);
  return { page: wrapHtmlPage(html, title || 'Document'), kind, chars: html.length };
}
