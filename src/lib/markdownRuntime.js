// ─── Markdown in the browser ────────────────────────────────────────────────
// Glue between the pure engine (markdown.js / latex.js) and the page:
//   * lazy-loads marked, DOMPurify, KaTeX (+ mhchem) and Mermaid from CDNs,
//     each only when a document actually needs it
//   * sanitises the HTML before it reaches the DOM (documents are untrusted)
//   * after insertion: typesets maths, draws diagrams, wires copy buttons and
//     in-page anchors
// Offline or CDN failures degrade to readable fallbacks (the TeX source, the
// diagram source) instead of breaking the whole document.

import { createMarkdownEngine } from './markdown.js';
import { texToMarkdown } from './latex.js';

const URLS = {
  marked: 'https://cdnjs.cloudflare.com/ajax/libs/marked/12.0.2/marked.min.js',
  purify: 'https://cdnjs.cloudflare.com/ajax/libs/dompurify/3.1.6/purify.min.js',
  katex: 'https://cdnjs.cloudflare.com/ajax/libs/KaTeX/0.16.9/katex.min.js',
  katexCss: 'https://cdnjs.cloudflare.com/ajax/libs/KaTeX/0.16.9/katex.min.css',
  mhchem: 'https://cdnjs.cloudflare.com/ajax/libs/KaTeX/0.16.9/contrib/mhchem.min.js',
  mermaid: 'https://cdn.jsdelivr.net/npm/mermaid@10.9.3/dist/mermaid.min.js',
};

const scripts = new Map();
function loadScript(url) {
  if (scripts.has(url)) return scripts.get(url);
  const p = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = url;
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => {
      scripts.delete(url); // allow a retry after a network hiccup
      reject(new Error('Failed to load ' + url));
    };
    document.head.appendChild(s);
  });
  scripts.set(url, p);
  return p;
}

function loadCss(url) {
  if (document.querySelector('link[href="' + url + '"]')) return;
  const l = document.createElement('link');
  l.rel = 'stylesheet';
  l.href = url;
  l.crossOrigin = 'anonymous';
  document.head.appendChild(l);
}

/* ───────────────────────────── engine + sanitiser ───────────────────────── */

let engine = null;
async function getEngine() {
  if (engine) return engine;
  if (!window.marked || !window.marked.Marked) await loadScript(URLS.marked);
  engine = createMarkdownEngine(window.marked);
  return engine;
}

const FORBIDDEN_TAGS = ['script', 'style', 'iframe', 'object', 'embed', 'form', 'link', 'meta', 'base', 'frame', 'frameset', 'svg', 'math'];

// Used only when DOMPurify cannot be loaded (offline): strips the obviously
// dangerous things with the browser's own parser.
function fallbackSanitize(html) {
  const doc = new DOMParser().parseFromString('<body>' + html + '</body>', 'text/html');
  doc.body.querySelectorAll(FORBIDDEN_TAGS.join(',')).forEach((el) => el.remove());
  doc.body.querySelectorAll('*').forEach((el) => {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      const val = attr.value.trim().toLowerCase();
      if (name.startsWith('on') || name === 'srcdoc' || ((name === 'href' || name === 'src' || name === 'xlink:href') && /^(javascript|vbscript|data:text)/.test(val))) {
        el.removeAttribute(attr.name);
      }
    }
  });
  return doc.body.innerHTML;
}

let purifyReady = null;
async function sanitize(html) {
  try {
    if (!window.DOMPurify) await loadScript(URLS.purify);
    if (!purifyReady) {
      purifyReady = true;
      window.DOMPurify.addHook('afterSanitizeAttributes', (node) => {
        if (node.tagName === 'A' && /^https?:/i.test(node.getAttribute('href') || '')) {
          node.setAttribute('target', '_blank');
          node.setAttribute('rel', 'noopener noreferrer');
        }
      });
    }
    return window.DOMPurify.sanitize(html, { USE_PROFILES: { html: true }, FORBID_TAGS: FORBIDDEN_TAGS, ADD_ATTR: ['target'] });
  } catch (err) {
    console.warn('DOMPurify unavailable, using the built-in sanitiser', err);
    return fallbackSanitize(html);
  }
}

/**
 * @param {string} text
 * @param {'md'|'tex'} [kind]
 * @returns {Promise<string>} sanitised HTML
 */
async function renderToHtml(text, kind) {
  const eng = await getEngine();
  const markdown = kind === 'tex' ? texToMarkdown(text) : text;
  const { html } = eng.render(markdown);
  return sanitize(html);
}

/** The Markdown the .tex file turns into (for "Convert to Markdown"). */
function texToMarkdownText(text) {
  return texToMarkdown(text);
}

/* ───────────────────────────── post-insertion work ───────────────────────── */

let mathReady = null;
function ensureMath() {
  if (!mathReady) {
    loadCss(URLS.katexCss);
    mathReady = loadScript(URLS.katex)
      .then(() => loadScript(URLS.mhchem).catch(() => undefined))
      .catch((err) => { mathReady = null; throw err; });
  }
  return mathReady;
}

// KaTeX output by (display mode, TeX source). Large documents repeat the
// same formulas a lot (a 600 KB maths text had 7,481 formulas but only
// 4,417 distinct ones, $x$ alone 141 times), and live-edit re-renders
// would otherwise re-typeset every formula on each keystroke pause.
const mathCache = new Map();

function typesetOne(el) {
  const block = el.classList.contains('md-math-block');
  const tex = el.dataset.tex || '';
  try {
    const key = (block ? '$$' : '$') + tex;
    let rendered = mathCache.get(key);
    if (rendered === undefined) {
      rendered = window.katex.renderToString(tex, {
        displayMode: block, throwOnError: false, strict: 'ignore', trust: false, output: 'htmlAndMathml',
      });
      mathCache.set(key, rendered);
    }
    el.innerHTML = rendered;
    el.classList.add('md-math-done');
  } catch (err) {
    el.classList.add('md-math-error');
    el.title = String(err && err.message ? err.message : err);
  }
}

let mathObserver = null;

async function typesetMath(host) {
  const nodes = Array.from(host.querySelectorAll('.md-math'));
  if (mathObserver) { mathObserver.disconnect(); mathObserver = null; }
  if (!nodes.length) return;
  try {
    await ensureMath();
  } catch {
    return; // keep the TeX source visible as the fallback
  }
  // A large document can hold thousands of formulas; typesetting them all
  // up front builds hundreds of thousands of DOM nodes and freezes the
  // page for seconds before anything can be read. Past a threshold, only
  // typeset formulas as they approach the viewport (the TeX source stays
  // visible until then), and do the rest if the user prints.
  if (nodes.length > 800 && typeof IntersectionObserver !== 'undefined') {
    const pending = new Set(nodes);
    mathObserver = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        mathObserver.unobserve(entry.target);
        pending.delete(entry.target);
        typesetOne(entry.target);
      }
    }, { rootMargin: '1500px 0px' });
    nodes.forEach((el) => mathObserver.observe(el));
    window.addEventListener('beforeprint', () => {
      pending.forEach((el) => typesetOne(el));
      pending.clear();
    }, { once: true });
    return;
  }
  let sinceYield = 0;
  for (const el of nodes) {
    typesetOne(el);
    // Let the browser breathe between batches instead of freezing it
    // (spinner included) for the whole loop.
    if (++sinceYield >= 250) {
      sinceYield = 0;
      await new Promise((r) => setTimeout(r, 0));
    }
  }
}

let mermaidReady = null;
const diagramCache = new Map();
let diagramSeq = 0;

async function drawDiagrams(host) {
  const nodes = Array.from(host.querySelectorAll('.md-mermaid'));
  if (!nodes.length) return;
  try {
    if (!mermaidReady) {
      mermaidReady = loadScript(URLS.mermaid).then(() => {
        const dark = !!(document.documentElement.getAttribute('data-darkreader-mode') || document.querySelector('style.darkreader'));
        window.mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: dark ? 'dark' : 'default' });
      });
    }
    await mermaidReady;
  } catch {
    mermaidReady = null;
    return; // the diagram source stays visible
  }
  for (const el of nodes) {
    // DOMPurify strips data-src, so read the source from the placeholder <pre>.
    const src = (el.querySelector('.md-mermaid-src')?.textContent || el.dataset.src || '').trim();
    try {
      let svg = diagramCache.get(src);
      if (!svg) {
        const out = await window.mermaid.render('md-mmd-' + (diagramSeq++), src);
        svg = out.svg;
        diagramCache.set(src, svg);
      }
      el.innerHTML = svg;
      el.classList.add('md-mermaid-done');
    } catch (err) {
      el.classList.add('md-mermaid-error');
      const msg = document.createElement('div');
      msg.className = 'md-diagram-error';
      msg.textContent = 'Diagram error: ' + String(err && err.message ? err.message : err).split('\n')[0];
      el.prepend(msg);
    }
    document.querySelectorAll('[id^="dmd-md-mmd-"]').forEach((n) => n.remove()); // mermaid's temp nodes
  }
}

function wireCodeCopyButtons(host) {
  host.querySelectorAll('.md-code-copy').forEach((btn) => {
    btn.onclick = async () => {
      const target = host.querySelector('#' + btn.dataset.codeTarget);
      if (!target) return;
      const reset = (label) => {
        btn.textContent = label;
        setTimeout(() => {
          btn.textContent = 'Copy';
          btn.classList.remove('copied');
        }, 1400);
      };
      try {
        await navigator.clipboard.writeText(target.textContent);
        btn.classList.add('copied');
        reset('Copied!');
      } catch {
        reset('Failed');
      }
    };
  });
}

// In-page links (TOC, footnotes, heading anchors) scroll instead of changing
// the URL hash, which the site's router would otherwise react to.
function wireAnchors(host) {
  const root = host.querySelector('.md-render');
  if (!root) return;
  root.addEventListener('click', (e) => {
    const a = e.target.closest ? e.target.closest('a[href^="#"]') : null;
    if (!a) return;
    const id = decodeURIComponent(a.getAttribute('href').slice(1));
    const target = id ? document.getElementById(id) : null;
    e.preventDefault();
    if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
}

/** Call after the sanitised HTML has been put into `host`. */
async function enhanceMarkdown(host) {
  wireCodeCopyButtons(host);
  wireAnchors(host);
  await Promise.allSettled([typesetMath(host), drawDiagrams(host)]);
}

export { renderToHtml, enhanceMarkdown, texToMarkdownText };
