// ─── Markdown engine (pure, no DOM) ─────────────────────────────────────────
// Turns Markdown text into an HTML string. It is a superset of GitHub-flavoured
// Markdown built on `marked` (v12) extensions, so it runs unchanged in the
// browser (marked comes from a CDN there) and in Node (unit tests).
//
// Beyond GFM it understands:
//   math        $x$  $$..$$  \(..\)  \[..\]  \begin{align}..\end{align}  ```math
//               (rendered later by KaTeX, \ce{..} chemistry via mhchem)
//   diagrams    ```mermaid
//   tables      ```csv / ```tsv fences become real tables
//   footnotes   [^1] / [^1]: text
//   callouts    > [!NOTE] (GitHub alerts) and ::: warning Title ... :::
//   details     ::: details Summary ... :::
//   def. lists  Term\n: Definition
//   inline      ==mark==  ++inserted++  H~2~O  x^2^  :emoji:
//   front matter (--- yaml ---), [TOC], heading anchors
//
// The output is NOT sanitised here; markdownRuntime.js sanitises it before it
// touches the page. Math and diagrams are emitted as placeholders carrying the
// source in the placeholder element itself.
//
// micro-react note: this file is loaded through a text-based module loader.
// Keep regex literals after ( , = : [ ! & | ? { ; or `return` (never after
// `=>`), keep spaces around `<`, and never start a line inside a template
// literal with the word import or export. scripts/check-micro-react.mjs
// enforces this in CI.

const esc = (s) => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const EMOJI = {
  smile: '😄', grin: '😁', joy: '😂', wink: '😉', heart: '❤️', thumbsup: '👍', '+1': '👍', thumbsdown: '👎',
  '-1': '👎', tada: '🎉', rocket: '🚀', fire: '🔥', star: '⭐', sparkles: '✨', warning: '⚠️', bug: '🐛',
  check: '✅', white_check_mark: '✅', x: '❌', question: '❓', exclamation: '❗', bulb: '💡', memo: '📝',
  book: '📖', books: '📚', link: '🔗', lock: '🔒', key: '🔑', eyes: '👀', thinking: '🤔', clap: '👏',
  pray: '🙏', wave: '👋', muscle: '💪', ok_hand: '👌', point_right: '👉', zap: '⚡', sun: '☀️', moon: '🌙',
  cloud: '☁️', snowflake: '❄️', coffee: '☕', pizza: '🍕', beer: '🍺', cake: '🍰', computer: '💻',
  phone: '📱', email: '📧', calendar: '📅', chart: '📈', trophy: '🏆', gift: '🎁', bell: '🔔', flag: '🚩',
  construction: '🚧', hourglass: '⌛', clock: '🕒', house: '🏠', car: '🚗', airplane: '✈️', earth: '🌍',
  tree: '🌳', cat: '🐱', dog: '🐶', skull: '💀', ghost: '👻', robot: '🤖', sob: '😭', rage: '😡',
  sunglasses: '😎', hug: '🤗', shrug: '🤷', facepalm: '🤦', 100: '💯', boom: '💥', pushpin: '📌',
};

const ALERTS = { NOTE: 'Note', TIP: 'Tip', IMPORTANT: 'Important', WARNING: 'Warning', CAUTION: 'Caution' };
const CONTAINER_TITLES = {
  note: 'Note', tip: 'Tip', info: 'Info', important: 'Important', warning: 'Warning', caution: 'Caution',
  danger: 'Danger', success: 'Success', question: 'Question', example: 'Example', abstract: 'Abstract',
  quote: 'Quote', bug: 'Bug', theorem: 'Theorem', lemma: 'Lemma', proof: 'Proof', definition: 'Definition',
  remark: 'Remark', corollary: 'Corollary',
};

const MATH_ENVS = 'equation|align|gather|multline|eqnarray|flalign|alignat|split|cases|matrix|pmatrix|bmatrix|vmatrix|Vmatrix|Bmatrix|array|aligned|gathered|displaymath|math';
// KaTeX does not know these environments; map them to the closest one it does.
const ENV_ALIASES = { multline: 'gather', eqnarray: 'align', flalign: 'align' };

function normalizeEnv(tex) {
  const m = tex.match(/^\s*\\begin\{(multline|eqnarray|flalign)(\*?)\}([\s\S]*)\\end\{\1\2\}\s*$/);
  if (!m) return tex;
  const to = ENV_ALIASES[m[1]];
  return '\\begin{' + to + m[2] + '}' + m[3] + '\\end{' + to + m[2] + '}';
}

/* ───────────────────────── code-aware text walking ───────────────────────── */

/** Splits text into [{ code: boolean, text }] where code = fenced block. */
function splitFences(text) {
  const lines = text.split('\n');
  const out = [];
  let buf = [];
  let fence = null;
  const flush = (code) => {
    if (buf.length) out.push({ code, text: buf.join('\n') });
    buf = [];
  };
  for (const line of lines) {
    if (!fence) {
      const m = line.match(/^ {0,3}(`{3,}|~{3,})/);
      if (m) {
        flush(false);
        fence = { ch: m[1][0], len: m[1].length };
        buf.push(line);
        continue;
      }
      buf.push(line);
    } else {
      buf.push(line);
      const m = line.match(/^ {0,3}(`{3,}|~{3,})\s*$/);
      if (m && m[1][0] === fence.ch && m[1].length >= fence.len) {
        flush(true);
        fence = null;
      }
    }
  }
  flush(fence !== null);
  return out;
}

/** Applies fn to prose only: skips fenced blocks and `inline code` spans. */
function mapProse(text, fn) {
  return splitFences(text).map((seg) => {
    if (seg.code) return seg.text;
    return seg.text.split(/((`+)[\s\S]*?\2(?!`))/g)
      .map((part, i) => {
        // split() with 2 groups yields [prose, codeSpan, ticks, prose, ...]
        const phase = i % 3;
        if (phase === 0) return fn(part);
        if (phase === 1) return part;
        return '';
      }).join('');
  }).join('\n');
}

/* ───────────────────────────── pre-processing ───────────────────────────── */

function parseFrontMatter(text) {
  const m = text.match(/^---[ \t]*\n([\s\S]*?)\n(?:---|\.\.\.)[ \t]*(?:\n|$)/);
  if (!m) return { body: text, meta: null };
  const meta = [];
  for (const line of m[1].split('\n')) {
    const kv = line.match(/^([A-Za-z0-9_.-]+)\s*:\s*(.*)$/);
    if (kv) meta.push([kv[1], kv[2].replace(/^["']|["']$/g, '')]);
    else if (line.trim() && meta.length) meta[meta.length - 1][1] += ' ' + line.trim().replace(/^-\s*/, '');
    else if (line.trim()) return { body: text, meta: null };
  }
  return { body: text.slice(m[0].length), meta: meta.length ? meta : null };
}

/** Pulls `[^id]: text` definitions out; returns the remaining text and the map. */
function extractFootnoteDefs(text) {
  const defs = new Map();
  const kept = [];
  let current = null;
  for (const seg of splitFences(text)) {
    if (seg.code) { current = null; kept.push(seg.text); continue; }
    const out = [];
    for (const line of seg.text.split('\n')) {
      const m = line.match(/^\[\^([^\]\s]+)\]:[ \t]*(.*)$/);
      if (m) {
        current = m[1];
        defs.set(current, m[2]);
        continue;
      }
      if (current && (/^(?: {2,}|\t)\S/.test(line))) {
        defs.set(current, defs.get(current) + '\n' + line.trim());
        continue;
      }
      if (current && line.trim() === '') { out.push(line); continue; }
      current = null;
      out.push(line);
    }
    kept.push(out.join('\n'));
  }
  return { text: kept.join('\n'), defs };
}

function slugify(raw) {
  const s = String(raw).toLowerCase().replace(/<[^>]*>/g, '').replace(/&[a-z#0-9]+;/g, '')
    .replace(/[^\p{L}\p{N}\s-]/gu, '').trim().replace(/\s+/g, '-');
  return s || 'section';
}

/* ─────────────────────────────── csv tables ─────────────────────────────── */

function parseDelimited(text, delim) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && cell === '') quoted = true;
    else if (c === delim) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      rows.push(row); row = [];
    } else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.length > 1 || (r.length === 1 && r[0] !== ''));
}

function delimitedTable(code, delim) {
  const rows = parseDelimited(code, delim).slice(0, 2000);
  if (!rows.length) return '';
  const head = rows[0].map((c) => '<th>' + esc(c) + '</th>').join('');
  const body = rows.slice(1).map((r) => '<tr>' + r.map((c) => '<td>' + esc(c) + '</td>').join('') + '</tr>').join('');
  return '<div class="md-table-wrap"><table class="md-csv"><thead><tr>' + head + '</tr></thead><tbody>' + body + '</tbody></table></div>\n';
}

/* ──────────────────────────────── the engine ─────────────────────────────── */

let codeSeq = 0;

/**
 * @param {{ Marked: Function }} markedLib the `marked` namespace (window.marked or the npm module)
 * @returns {{ render(text: string): { html: string, headings: Array, hasMath: boolean, hasDiagrams: boolean, meta: Array|null } }}
 */
function createMarkdownEngine(markedLib) {
  const Marked = markedLib.Marked;
  if (typeof Marked !== 'function') throw new Error('marked 5+ (the Marked class) is required');

  // Per-render state (marked.parse is synchronous, so this is safe).
  let state = null;
  const freshState = () => ({ headings: [], slugs: new Map(), hasMath: false, hasDiagrams: false });

  const mathHtml = (tex, display) => {
    state.hasMath = true;
    const src = display ? '$$' + tex + '$$' : '$' + tex + '$';
    return '<' + (display ? 'div' : 'span') + ' class="md-math ' + (display ? 'md-math-block' : 'md-math-inline')
      + '" data-tex="' + esc(tex) + '"><span class="md-math-src">' + esc(src) + '</span></' + (display ? 'div' : 'span') + '>';
  };

  const md = new Marked({ gfm: true, breaks: true });

  // marked calls a block extension's start() with the whole remaining
  // document at every block, to find where a paragraph should be cut.
  // Searching all of it is O(n^2) on a large file (a 600 KB document took
  // ~7 s, almost all of it in the container/deflist start regexes scanning
  // for patterns that never occur). Only the current chunk matters: a
  // match after a blank line is reached by normal block tokenisation
  // anyway, so search up to the first blank line and no further.
  const lineStart = (re) => (src) => {
    const blank = src.search(/\n[ \t]*\n/);
    const chunk = blank < 0 ? src : src.slice(0, blank + 1);
    const i = chunk.search(re);
    if (i < 0) return undefined;
    return chunk[i] === '\n' ? i + 1 : i;
  };

  md.use({
    extensions: [
      // ── display math ──
      {
        name: 'blockMath', level: 'block',
        start: lineStart(/(?:^|\n) {0,3}(?:\$\$|\\\[|\\begin\{(?:equation|align|gather|multline|eqnarray|flalign|alignat|split|cases|[bBpvV]?matrix|array|aligned|gathered|displaymath|math)\*?\})/),
        tokenizer(src) {
          let m = src.match(/^ {0,3}\$\$([\s\S]+?)\$\$[ \t]*(?=\n|$)\n?/);
          if (m) return { type: 'blockMath', raw: m[0], tex: m[1].trim() };
          m = src.match(/^ {0,3}\\\[([\s\S]+?)\\\][ \t]*(?=\n|$)\n?/);
          if (m) return { type: 'blockMath', raw: m[0], tex: m[1].trim() };
          m = src.match(new RegExp('^ {0,3}(\\\\begin\\{(' + MATH_ENVS + ')(\\*?)\\}[\\s\\S]*?\\\\end\\{\\2\\3\\})[ \\t]*(?=\\n|$)\\n?'));
          if (m) {
            const env = m[2];
            const tex = env === 'displaymath' || env === 'math'
              ? m[1].replace(/^\\begin\{\w+\}|\\end\{\w+\}$/g, '').trim()
              : normalizeEnv(m[1]);
            return { type: 'blockMath', raw: m[0], tex };
          }
          return undefined;
        },
        renderer(token) { return mathHtml(token.tex, true) + '\n'; },
      },
      // ── inline math ──
      {
        name: 'inlineMath', level: 'inline',
        start(src) { return src.search(/\$|\\\(/); },
        tokenizer(src) {
          let m = src.match(/^\\\(([\s\S]+?)\\\)/);
          if (m) return { type: 'inlineMath', raw: m[0], tex: m[1].trim(), display: false };
          m = src.match(/^\$\$([^\n]+?)\$\$/);
          if (m) return { type: 'inlineMath', raw: m[0], tex: m[1].trim(), display: true };
          m = src.match(/^\$(?![\s$])((?:\\\$|[^$\n])*?[^\s\\$])\$(?!\d)/);
          if (m) return { type: 'inlineMath', raw: m[0], tex: m[1], display: false };
          return undefined;
        },
        renderer(token) { return mathHtml(token.tex, false); },
      },
      // ── ::: callouts and ::: details ──
      {
        name: 'container', level: 'block',
        start: lineStart(/(?:^|\n) {0,3}:{3,}/),
        tokenizer(src) {
          const m = src.match(/^ {0,3}(:{3,})[ \t]*([A-Za-z][\w-]*)[ \t]*([^\n]*)\n([\s\S]*?)\n {0,3}\1[ \t]*(?:\n|$)/);
          if (!m) return undefined;
          const token = { type: 'container', raw: m[0], kind: m[2].toLowerCase(), title: m[3].trim(), tokens: [] };
          token.tokens = this.lexer.blockTokens(m[4], []);
          return token;
        },
        renderer(token) {
          const body = this.parser.parse(token.tokens);
          if (token.kind === 'details' || token.kind === 'spoiler' || token.kind === 'collapse') {
            return '<details class="md-details"><summary>' + esc(token.title || 'Details') + '</summary>' + body + '</details>\n';
          }
          const title = token.title || CONTAINER_TITLES[token.kind] || token.kind;
          return '<div class="md-callout md-callout-' + esc(token.kind) + '"><div class="md-callout-title">'
            + esc(title) + '</div>' + body + '</div>\n';
        },
      },
      // ── definition lists ──
      {
        name: 'deflist', level: 'block',
        start: lineStart(/(?:^|\n)(?![ \t]*[#>|`~:\-*+\n])[^\n]+\n:[ \t]/),
        tokenizer(src) {
          const m = src.match(/^(?:(?![ \t]*[#>|`~:\-*+])[^\n]+\n(?::[ \t]+[^\n]*(?:\n|$))+\n?)+/);
          if (!m) return undefined;
          const items = [];
          for (const line of m[0].split('\n')) {
            if (!line.trim()) continue;
            if (/^:[ \t]/.test(line)) {
              items[items.length - 1].defs.push(this.lexer.inlineTokens(line.replace(/^:[ \t]+/, '')));
            } else {
              items.push({ term: this.lexer.inlineTokens(line.trim()), defs: [] });
            }
          }
          return { type: 'deflist', raw: m[0], items };
        },
        renderer(token) {
          return '<dl>' + token.items.map((it) => '<dt>' + this.parser.parseInline(it.term) + '</dt>'
            + it.defs.map((d) => '<dd>' + this.parser.parseInline(d) + '</dd>').join('')).join('') + '</dl>\n';
        },
      },
      // ── ==mark==  ++ins++  ~sub~  ^sup^ ──
      {
        name: 'mark', level: 'inline',
        start(src) { return src.indexOf('=='); },
        tokenizer(src) {
          const m = src.match(/^==(?!=)((?:[^=\n]|=(?!=))+?)==(?!=)/);
          if (!m) return undefined;
          return { type: 'mark', raw: m[0], tokens: this.lexer.inlineTokens(m[1]) };
        },
        renderer(token) { return '<mark>' + this.parser.parseInline(token.tokens) + '</mark>'; },
      },
      {
        name: 'ins', level: 'inline',
        start(src) { return src.indexOf('++'); },
        tokenizer(src) {
          const m = src.match(/^\+\+(?![+\s])((?:[^+\n]|\+(?!\+))+?)\+\+(?!\+)/);
          if (!m) return undefined;
          return { type: 'ins', raw: m[0], tokens: this.lexer.inlineTokens(m[1]) };
        },
        renderer(token) { return '<ins>' + this.parser.parseInline(token.tokens) + '</ins>'; },
      },
      {
        name: 'sub', level: 'inline',
        start(src) { return src.indexOf('~'); },
        tokenizer(src) {
          const m = src.match(/^~(?!~)([^\s~]+)~(?!~)/);
          return m ? { type: 'sub', raw: m[0], text: m[1] } : undefined;
        },
        renderer(token) { return '<sub>' + esc(token.text) + '</sub>'; },
      },
      {
        name: 'sup', level: 'inline',
        start(src) { return src.indexOf('^'); },
        tokenizer(src) {
          const m = src.match(/^\^(?!\^)([^\s^]+)\^/);
          return m ? { type: 'sup', raw: m[0], text: m[1] } : undefined;
        },
        renderer(token) { return '<sup>' + esc(token.text) + '</sup>'; },
      },
    ],

    renderer: {
      code(code, infostring) {
        const lang = String(infostring || '').trim().split(/\s+/)[0].toLowerCase();
        if (lang === 'mermaid') {
          state.hasDiagrams = true;
          // No data-src attribute: DOMPurify strips it, so the runtime reads
          // the diagram source back out of the <pre> below.
          return '<div class="md-mermaid"><pre class="md-mermaid-src">' + esc(code) + '</pre></div>\n';
        }
        if (lang === 'math' || lang === 'latex' || lang === 'tex' || lang === 'katex') return mathHtml(code.trim(), true) + '\n';
        if (lang === 'csv' || lang === 'tsv') {
          const t = delimitedTable(code, lang === 'tsv' ? '\t' : ',');
          if (t) return t;
        }
        const label = lang || 'txt';
        const id = 'md-code-' + (codeSeq++).toString(36);
        return '<div class="md-code-block"><div class="md-code-head"><span class="md-code-lang">' + esc(label)
          + '</span><button type="button" class="md-code-copy" data-code-target="' + id + '">Copy</button></div>'
          + '<pre><code id="' + id + '" class="language-' + esc(label) + '">' + esc(code) + '</code></pre></div>\n';
      },
      heading(text, level, raw) {
        // The md- prefix keeps ids clear of DOM-clobbering names (title, location...)
        // that sanitisers strip.
        const base = 'md-' + slugify(raw);
        const n = state.slugs.get(base) || 0;
        state.slugs.set(base, n + 1);
        const id = n ? base + '-' + n : base;
        state.headings.push({ level, id, text: String(raw).replace(/<[^>]*>/g, '') });
        return '<h' + level + ' id="' + id + '">' + text + '<a class="md-anchor" href="#' + id + '" aria-label="Link to this section">#</a></h' + level + '>\n';
      },
      table(header, body) {
        return '<div class="md-table-wrap"><table><thead>' + header + '</thead>' + (body ? '<tbody>' + body + '</tbody>' : '') + '</table></div>\n';
      },
      blockquote(quote) {
        const m = quote.match(/^\s*<p>\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*(?:<br\s*\/?>)?\s*/i);
        if (!m) return '<blockquote>\n' + quote + '</blockquote>\n';
        const kind = m[1].toUpperCase();
        const rest = quote.slice(m[0].length).replace(/^(?=<\/p>)<\/p>\s*/, '');
        const inner = /^<\/p>/.test(quote.slice(m[0].length)) ? rest : '<p>' + rest;
        return '<div class="md-callout md-callout-' + kind.toLowerCase() + '"><div class="md-callout-title">'
          + ALERTS[kind] + '</div>' + inner + '</div>\n';
      },
      link(href, title, text) {
        if (href === null || /^\s*(?:javascript|vbscript|data):/i.test(href)) return text;
        const ext = /^https?:\/\//i.test(href);
        return '<a href="' + esc(href) + '"' + (title ? ' title="' + esc(title) + '"' : '')
          + (ext ? ' target="_blank" rel="noopener noreferrer"' : '') + '>' + text + '</a>';
      },
      image(href, title, text) {
        if (href === null) return esc(text);
        return '<img src="' + esc(href) + '" alt="' + esc(text) + '"' + (title ? ' title="' + esc(title) + '"' : '') + ' loading="lazy">';
      },
    },
  });

  function tocHtml(headings) {
    const hs = headings.filter((h) => h.level <= 4);
    if (!hs.length) return '';
    const min = Math.min(...hs.map((h) => h.level));
    return '<nav class="md-toc" aria-label="Table of contents"><div class="md-toc-title">Contents</div><ul>'
      + hs.map((h) => '<li class="md-toc-l' + (h.level - min + 1) + '"><a href="#' + h.id + '">' + esc(h.text) + '</a></li>').join('')
      + '</ul></nav>\n';
  }

  function render(input) {
    state = freshState();
    let text = String(input ?? '').replace(/\r\n?/g, '\n');
    const fm = parseFrontMatter(text);
    text = fm.body;

    // [TOC] markers (outside code) become a placeholder replaced after parsing.
    let hasToc = false;
    text = mapProse(text, (p) => p.replace(/^[ \t]*(?:\[TOC\]|\[\[toc\]\]|<!--\s*toc\s*-->)[ \t]*$/gim, () => {
      hasToc = true;
      return '\n\nMDTOCSLOT\n\n';
    }));

    // Footnotes.
    const fnExtract = extractFootnoteDefs(text);
    text = fnExtract.text;
    const order = [];
    if (fnExtract.defs.size) {
      text = mapProse(text, (p) => p.replace(/\[\^([^\]\s]+)\]/g, (whole, id) => {
        if (!fnExtract.defs.has(id)) return whole;
        let n = order.indexOf(id) + 1;
        if (!n) { order.push(id); n = order.length; }
        return '<sup class="md-fnref"><a href="#md-fn-' + esc(id) + '" id="md-fnref-' + esc(id) + '">' + n + '</a></sup>';
      }));
    }

    // :emoji: shortcodes
    text = mapProse(text, (p) => p.replace(/(^|[^\w:]):([a-z0-9_+-]+):(?![\w:])/g, (whole, pre, name) => (EMOJI[name] ? pre + EMOJI[name] : whole)));

    let html = md.parse(text);

    if (order.length) {
      html += '<section class="md-footnotes"><hr><ol>' + order.map((id) => {
        const body = md.parse(fnExtract.defs.get(id)).trim().replace(/<\/p>$/, '');
        return '<li id="md-fn-' + esc(id) + '">' + body + ' <a class="md-fn-back" href="#md-fnref-' + esc(id) + '" aria-label="Back to text">↩</a></p></li>';
      }).join('') + '</ol></section>\n';
    }

    if (hasToc) html = html.replace(/<p>\s*MDTOCSLOT\s*<\/p>/g, () => tocHtml(state.headings));

    if (fm.meta) {
      html = '<details class="md-frontmatter"><summary>Document properties</summary><table>'
        + fm.meta.map(([k, v]) => '<tr><th>' + esc(k) + '</th><td>' + esc(v) + '</td></tr>').join('')
        + '</table></details>\n' + html;
    }

    const result = { html, headings: state.headings, hasMath: state.hasMath, hasDiagrams: state.hasDiagrams, meta: fm.meta };
    state = null;
    return result;
  }

  return { render };
}

export { createMarkdownEngine, delimitedTable, slugify, mapProse, splitFences, esc as escapeHtml };
