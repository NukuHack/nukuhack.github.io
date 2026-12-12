// ─── LaTeX → Markdown ────────────────────────────────────────────────────────
// A pragmatic converter for the part of LaTeX that makes up most documents:
// title block, sections with numbering, lists, tables, figures, verbatim and
// listings, footnotes, citations + bibliography, cross references, accents,
// user macros, and all maths (kept as maths for KaTeX).
// The output is ordinary Markdown for the engine in markdown.js. Anything the
// converter does not understand is dropped quietly (unknown \cmd{text} keeps
// its text) rather than shown as raw markup.
//
// Pure functions, no DOM. See the micro-react note in markdown.js.

const NUL = '\u0000';
const HARD_BREAK = '\u0001';

function braceGroup(s, i) {
  // s[i] must be "{". Returns [content, indexAfterClosingBrace] or null.
  if (s[i] !== '{') return null;
  let depth = 0;
  for (let j = i; j < s.length; j++) {
    const c = s[j];
    if (c === '\\') { j++; continue; }
    if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) return [s.slice(i + 1, j), j + 1];
    }
  }
  return null;
}

/** Replaces \name{a}{b}... (n braced args, optional [..] skipped) using fn(args). */
function replaceCommand(text, name, nArgs, fn) {
  const re = new RegExp('\\\\' + name + '(?![A-Za-z])\\*?', 'g');
  let out = '';
  let last = 0;
  let m;
  while ((m = re.exec(text)) !== null) {
    let pos = m.index + m[0].length;
    pos = skipOptional(text, pos);
    const args = [];
    let ok = true;
    for (let k = 0; k < nArgs; k++) {
      while (text[pos] === ' ') pos++;
      const g = braceGroup(text, pos);
      if (!g) { ok = false; break; }
      args.push(g[0]);
      pos = g[1];
    }
    if (!ok) continue;
    out += text.slice(last, m.index) + fn(...args);
    last = pos;
    re.lastIndex = pos;
  }
  return out + text.slice(last);
}

function skipOptional(text, pos) {
  let p = pos;
  while (text[p] === ' ') p++;
  if (text[p] === '[') {
    const end = text.indexOf(']', p);
    if (end > 0) return end + 1;
  }
  return pos;
}

const COMBINING = { "'": '\u0301', '`': '\u0300', '^': '\u0302', '"': '\u0308', '~': '\u0303', '=': '\u0304', '.': '\u0307' };
const LETTER_CMDS = {
  ss: 'ß', o: 'ø', O: 'Ø', ae: 'æ', AE: 'Æ', oe: 'œ', OE: 'Œ', aa: 'å', AA: 'Å', l: 'ł', L: 'Ł', i: 'ı', j: 'ȷ',
  LaTeX: 'LaTeX', TeX: 'TeX', ldots: '…', dots: '…', textellipsis: '…', textbackslash: '\\\\', textasciitilde: '~',
  textbullet: '•', textendash: '–', textemdash: '—', copyright: '©', textregistered: '®', texttrademark: '™',
  pounds: '£', euro: '€', S: '§', P: '¶', dag: '†', ddag: '‡', textdegree: '°', times: '×', div: '÷',
};

function convertAccents(t) {
  let out = t.replace(/\\([`'^"~=.])\s*\{?([A-Za-z])\}?/g, (m, a, ch) => (ch + COMBINING[a]).normalize('NFC'));
  out = out.replace(/\\([cvuH])\s*\{([A-Za-z])\}/g, (m, a, ch) => {
    const mark = { c: '\u0327', v: '\u030C', u: '\u0306', H: '\u030B' }[a];
    return (ch + mark).normalize('NFC');
  });
  out = out.replace(/\\([A-Za-z]+)(?:\{\})?/g, (m, name) => (Object.prototype.hasOwnProperty.call(LETTER_CMDS, name) ? LETTER_CMDS[name] : m));
  return out;
}

/** Applies \newcommand-style macros to a piece of text (used inside maths). */
function expandMacros(text, macros) {
  let out = text;
  for (let pass = 0; pass < 3; pass++) {
    let changed = false;
    for (const [name, def] of macros) {
      const n = def.args;
      const next = n === 0
        ? out.replace(new RegExp('\\\\' + name + '(?![A-Za-z])\\s?', 'g'), () => def.body)
        : replaceCommand(out, name, n, (...a) => def.body.replace(/#(\d)/g, (m, d) => a[Number(d) - 1] ?? ''));
      if (next !== out) { out = next; changed = true; }
    }
    if (!changed) break;
  }
  return out;
}

function collectMacros(src) {
  const macros = new Map();
  const grab = (re, build) => {
    let m;
    while ((m = re.exec(src)) !== null) {
      let pos = m.index + m[0].length;
      const first = braceGroup(src, pos);
      if (!first) continue;
      pos = first[1];
      build(m, first[0], pos);
    }
  };
  grab(/\\(?:re)?newcommand\*?\s*/g, (m, nameRaw, pos) => {
    const name = nameRaw.replace(/^\\/, '');
    let p = pos;
    let args = 0;
    const opt = src.slice(p).match(/^\s*\[(\d)\]/);
    if (opt) { args = Number(opt[1]); p += opt[0].length; }
    const body = braceGroup(src, src.slice(p).search(/\S/) + p);
    if (body) macros.set(name, { args, body: body[0] });
  });
  grab(/\\DeclareMathOperator(\*?)\s*/g, (m, nameRaw, pos) => {
    const name = nameRaw.replace(/^\\/, '');
    const body = braceGroup(src, src.slice(pos).search(/\S/) + pos);
    if (body) macros.set(name, { args: 0, body: '\\operatorname' + (m[1] ? '*' : '') + '{' + body[0] + '}' });
  });
  return macros;
}

const SECTION_LEVEL = { part: 1, chapter: 1, section: 2, subsection: 3, subsubsection: 4, paragraph: 5, subparagraph: 6 };

/** Pass 1: numbers sections / equations / figures / tables and records labels. */
function collectLabels(body) {
  const labels = new Map();
  const c = { sec: [0, 0, 0, 0], eq: 0, fig: 0, tab: 0 };
  let target = null;
  const re = /\\(chapter|section|subsection|subsubsection)(\*?)\s*(?:\[[^\]]*\])?\s*\{|\\begin\{(equation)\}|\\begin\{(figure|table)\*?\}|\\label\{([^}]*)\}/g;
  let m;
  while ((m = re.exec(body)) !== null) {
    if (m[1] && !m[2]) {
      const lvl = { chapter: 0, section: 0, subsection: 1, subsubsection: 2 }[m[1]];
      c.sec[lvl]++;
      for (let k = lvl + 1; k < 4; k++) c.sec[k] = 0;
      target = { kind: 'Section', num: c.sec.slice(0, lvl + 1).join('.') };
    } else if (m[3]) {
      c.eq++;
      target = { kind: 'Equation', num: String(c.eq) };
    } else if (m[4]) {
      if (m[4] === 'figure') { c.fig++; target = { kind: 'Figure', num: String(c.fig) }; }
      else { c.tab++; target = { kind: 'Table', num: String(c.tab) }; }
    } else if (m[5] !== undefined && target) {
      labels.set(m[5], target);
    }
  }
  return labels;
}

function protect(store, kind, value) {
  store.push({ kind, value });
  return NUL + (store.length - 1) + NUL;
}

function texToMarkdown(source) {
  let src = String(source ?? '').replace(/\r\n?/g, '\n');
  const store = [];
  const macros = collectMacros(src);

  // Keep only the document body; remember title data from the preamble.
  const docStart = src.indexOf('\\begin{document}');
  let body = docStart >= 0 ? src.slice(docStart + '\\begin{document}'.length) : src;
  const docEnd = body.indexOf('\\end{document}');
  if (docEnd >= 0) body = body.slice(0, docEnd);
  const meta = { title: '', author: '', date: '' };
  for (const key of Object.keys(meta)) {
    const at = src.search(new RegExp('\\\\' + key + '\\s*\\{'));
    if (at >= 0) { const g = braceGroup(src, src.indexOf('{', at)); if (g) meta[key] = g[0]; }
  }
  if (docStart < 0) {
    // No \begin{document}: strip the preamble-ish lines that are not content.
    body = body.replace(/^\s*\\(?:documentclass|usepackage)(?:\[[^\]]*\])?\{[^}]*\}\s*$/gm, '');
  }

  // 1. verbatim-like blocks and \verb, so nothing below touches them.
  body = body.replace(/\\begin\{(verbatim\*?|lstlisting|minted)\}(?:\{(\w+)\})?(?:\[[^\]]*\])?\n?([\s\S]*?)\\end\{\1\}/g, (m, env, lang, code) => {
    let language = lang || '';
    if (env === 'lstlisting') {
      const opt = m.match(/language=([\w+#-]+)/);
      language = opt ? opt[1].toLowerCase() : '';
    }
    return protect(store, 'code', '```' + language + '\n' + code.replace(/\n$/, '') + '\n```');
  });
  body = body.replace(/\\verb\*?(.)([\s\S]*?)\1/g, (m, d, code) => protect(store, 'text', '`' + code + '`'));

  // 2. comments
  body = body.replace(/(^|[^\\])%.*$/gm, '$1');

  // 3. maths → placeholders (display and inline)
  const mathClean = (t) => expandMacros(t, macros).replace(/\\label\{[^}]*\}/g, '').trim();
  const labelsPre = collectLabels(body);
  let eqCounter = 0;
  body = body.replace(/\\begin\{(equation|align|gather|multline|eqnarray|flalign|alignat|displaymath|math)(\*?)\}([\s\S]*?)\\end\{\1\2\}/g, (m, env, star, inner) => {
    let tex = mathClean(inner);
    if (env === 'equation' && !star) { eqCounter++; tex += ' \\tag{' + eqCounter + '}'; }
    if (env === 'equation' || env === 'displaymath' || env === 'math') return protect(store, 'display', tex);
    return protect(store, 'display', '\\begin{' + ({ multline: 'gather', eqnarray: 'align', flalign: 'align' }[env] || env) + '*}' + tex + '\\end{' + ({ multline: 'gather', eqnarray: 'align', flalign: 'align' }[env] || env) + '*}');
  });
  body = body.replace(/\$\$([\s\S]*?)\$\$/g, (m, t) => protect(store, 'display', mathClean(t)));
  body = body.replace(/\\\[([\s\S]*?)\\\]/g, (m, t) => protect(store, 'display', mathClean(t)));
  body = body.replace(/\\\(([\s\S]*?)\\\)/g, (m, t) => protect(store, 'inline', mathClean(t)));
  body = body.replace(/(^|[^\\$])\$([^$]+?)\$/g, (m, pre, t) => pre + protect(store, 'inline', mathClean(t)));

  // 4. join soft line breaks inside paragraphs (blank lines stay)
  body = body.replace(/([^\n])\n(?!\n)/g, '$1 ');

  // 5. bibliography
  const cites = new Map();
  let bibMd = '';
  body = body.replace(/\\begin\{thebibliography\}\{[^}]*\}([\s\S]*?)\\end\{thebibliography\}/, (m, inner) => {
    const items = inner.split(/\\bibitem(?:\[[^\]]*\])?/).slice(1);
    const lines = items.map((it, i) => {
      const g = braceGroup(it.trim(), 0);
      if (!g) return '';
      cites.set(g[0], i + 1);
      return (i + 1) + '. <span id="md-bib-' + g[0].replace(/[^\w-]/g, '') + '"></span>' + it.trim().slice(g[1] + 0).trim();
    }).filter(Boolean);
    bibMd = '\n\n## References\n\n' + lines.join('\n') + '\n\n';
    return protect(store, 'text', bibMd);
  });

  // 6. footnotes
  const footnotes = [];
  body = replaceCommand(body, 'footnote', 1, (text) => {
    footnotes.push(text);
    return '[^' + footnotes.length + ']';
  });

  // 7. sections with numbering
  const labels = labelsPre;
  const counters = [0, 0, 0, 0];
  {
    const re = /\\(part|chapter|section|subsection|subsubsection|paragraph|subparagraph)(\*?)\s*(?:\[[^\]]*\])?\s*\{/g;
    let out = '';
    let last = 0;
    let m;
    while ((m = re.exec(body)) !== null) {
      const brace = m.index + m[0].length - 1;
      const g = braceGroup(body, brace);
      if (!g) continue;
      const lvl = SECTION_LEVEL[m[1]];
      let prefix = '';
      if (!m[2] && lvl >= 2 && lvl <= 4) {
        counters[lvl - 2]++;
        for (let k = lvl - 1; k < 4; k++) counters[k] = 0;
        prefix = counters.slice(0, lvl - 1).join('.') + ' ';
      }
      const hashes = '#'.repeat(Math.min(lvl + (meta.title ? 0 : -1), 6) || 1);
      const text = lvl >= 5 ? '**' + g[0] + '**' : hashes + ' ' + prefix + g[0];
      out += body.slice(last, m.index) + '\n\n' + text + '\n\n';
      last = g[1];
      re.lastIndex = g[1];
    }
    body = out + body.slice(last);
  }

  // 8. environments
  body = body.replace(/\\begin\{abstract\}([\s\S]*?)\\end\{abstract\}/g, (m, t) => '\n\n::: abstract Abstract\n' + t.trim() + '\n:::\n\n');
  body = body.replace(/\\begin\{(theorem|lemma|proposition|corollary|definition|remark|example|proof)\}(?:\[([^\]]*)\])?([\s\S]*?)\\end\{\1\}/g,
    (m, env, name, t) => '\n\n::: ' + (env === 'proposition' ? 'theorem' : env) + ' ' + (name || env[0].toUpperCase() + env.slice(1)) + '\n' + t.trim() + '\n:::\n\n');
  body = body.replace(/\\begin\{(quote|quotation)\}([\s\S]*?)\\end\{\1\}/g, (m, e, t) => '\n\n> ' + t.trim().replace(/\n+/g, '\n> ') + '\n\n');
  body = body.replace(/\\begin\{(center|flushleft|flushright|minipage)\}(?:\{[^}]*\})?([\s\S]*?)\\end\{\1\}/g, (m, e, t) => '\n\n' + t + '\n\n');

  // lists, innermost first
  const listRe = /\\begin\{(itemize|enumerate|description)\}((?:(?!\\begin\{(?:itemize|enumerate|description)\})[\s\S])*?)\\end\{\1\}/;
  for (let guard = 0; guard < 50 && listRe.test(body); guard++) {
    body = body.replace(listRe, (m, kind, inner) => {
      const items = inner.split(/\\item\b/).slice(1);
      const lines = items.map((raw, i) => {
        let t = raw.trim();
        let label = '';
        const lm = t.match(/^\[([^\]]*)\]\s*/);
        if (lm) { label = lm[1]; t = t.slice(lm[0].length); }
        const marker = kind === 'enumerate' ? (i + 1) + '.' : '-';
        const head = kind === 'description' ? '**' + label + '** ' : '';
        const text = t.split('\n').map((l, k) => (k ? '    ' + l : l)).join('\n');
        return marker + ' ' + head + text;
      });
      return NUL + 'LIST' + NUL + '\n\n' + lines.join('\n') + '\n\n';
    });
    body = body.replace(new RegExp(NUL + 'LIST' + NUL, 'g'), '');
  }

  // tables
  body = body.replace(/\\begin\{tabular\*?\}(?:\{[^}]*\})?\s*\{([^}]*)\}([\s\S]*?)\\end\{tabular\*?\}/g, (m, spec, inner) => {
    const aligns = spec.replace(/[|@{}!<>]/g, '').replace(/p\d*/g, 'l').split('').filter((c) => 'lcr'.includes(c));
    const rows = inner.replace(/\\(?:hline|toprule|midrule|bottomrule)/g, '').replace(/\\cline\{[^}]*\}/g, '')
      .split(/\\\\(?:\[[^\]]*\])?/).map((r) => r.trim()).filter(Boolean)
      .map((r) => r.replace(/\\&/g, NUL + 'amp' + NUL).split('&').map((c) => c.replace(/\\multicolumn\{\d+\}\{[^}]*\}\{([\s\S]*)\}/, '$1').trim().replace(/\|/g, '\\|').split(NUL + 'amp' + NUL).join('&')));
    if (!rows.length) return '';
    const width = Math.max(...rows.map((r) => r.length));
    const pad = (r) => r.concat(Array(width - r.length).fill(''));
    const sep = Array.from({ length: width }, (x, i) => ({ l: ':---', c: ':---:', r: '---:' }[aligns[i] || 'l']));
    const line = (r) => '| ' + pad(r).join(' | ') + ' |';
    return '\n\n' + [line(rows[0]), '| ' + sep.join(' | ') + ' |', ...rows.slice(1).map(line)].join('\n') + '\n\n';
  });

  // figures / tables wrappers, captions, images
  body = body.replace(/\\begin\{(figure|table)\*?\}(?:\[[^\]]*\])?([\s\S]*?)\\end\{\1\*?\}/g, (m, env, inner) => {
    const label = [...labels.entries()].find(([k]) => inner.includes('\\label{' + k + '}'));
    const num = label ? label[1].num : '';
    const cap = replaceCommand(inner.match(/\\caption(?:\[[^\]]*\])?\{[\s\S]*\}/) ? inner.match(/\\caption(?:\[[^\]]*\])?\{[\s\S]*\}/)[0] : '', 'caption', 1, (t) => t);
    const capText = cap.split('\\label')[0].trim();
    const rest = inner.replace(/\\caption(?:\[[^\]]*\])?\{[\s\S]*\}/, '').replace(/\\label\{[^}]*\}/g, '');
    const title = (env === 'figure' ? 'Figure ' : 'Table ') + num;
    return '\n\n' + rest + '\n\n*' + title.trim() + (capText ? ': ' + capText : '') + '*\n\n';
  });
  body = body.replace(/\\includegraphics(?:\[[^\]]*\])?\{([^}]*)\}/g, (m, p) => '\n\n![' + p.replace(/^.*\//, '') + '](' + p + ')\n\n');

  // 9. inline commands (innermost-friendly, repeated)
  const inline = (t) => {
    let s = t;
    for (let i = 0; i < 4; i++) {
      s = replaceCommand(s, 'textbf', 1, (a) => '**' + a + '**');
      s = replaceCommand(s, 'textit', 1, (a) => '*' + a + '*');
      s = replaceCommand(s, 'emph', 1, (a) => '*' + a + '*');
      s = replaceCommand(s, 'textsl', 1, (a) => '*' + a + '*');
      s = replaceCommand(s, 'texttt', 1, (a) => '`' + a.replace(/`/g, '') + '`');
      s = replaceCommand(s, 'underline', 1, (a) => '<u>' + a + '</u>');
      s = replaceCommand(s, 'textsc', 1, (a) => a);
      s = replaceCommand(s, 'textsuperscript', 1, (a) => '<sup>' + a + '</sup>');
      s = replaceCommand(s, 'textsubscript', 1, (a) => '<sub>' + a + '</sub>');
      s = replaceCommand(s, 'href', 2, (u, a) => '[' + a + '](' + u + ')');
      s = replaceCommand(s, 'url', 1, (u) => '<' + u + '>');
      s = replaceCommand(s, 'textcolor', 2, (c, a) => a);
      s = replaceCommand(s, 'colorbox', 2, (c, a) => a);
      s = replaceCommand(s, 'mbox', 1, (a) => a);
      s = replaceCommand(s, 'text', 1, (a) => a);
    }
    s = s.replace(/\{\\(?:bf|bfseries)\s+([^{}]*)\}/g, '**$1**').replace(/\{\\(?:it|itshape|em)\s+([^{}]*)\}/g, '*$1*');
    s = replaceCommand(s, 'cite[tp]?', 1, (keys) => '[' + keys.split(',').map((k) => (cites.has(k.trim()) ? '[' + cites.get(k.trim()) + '](#md-bib-' + k.trim().replace(/[^\w-]/g, '') + ')' : k.trim())).join(', ') + ']');
    const refFn = (withKind, paren) => (key) => {
      const l = labels.get(key.trim());
      if (!l) return '??';
      const t = (withKind ? l.kind + ' ' : '') + l.num;
      return paren ? '(' + t + ')' : t;
    };
    s = replaceCommand(s, 'eqref', 1, refFn(false, true));
    s = replaceCommand(s, 'autoref', 1, refFn(true, false));
    s = replaceCommand(s, '[cC]ref', 1, refFn(true, false));
    s = replaceCommand(s, 'ref', 1, refFn(false, false));
    s = replaceCommand(s, 'pageref', 1, () => '');
    s = replaceCommand(s, 'label', 1, () => '');
    return s;
  };
  body = inline(body);

  body = body.replace(/\\maketitle/g, () => {
    const t = [];
    if (meta.title) t.push('# ' + inline(meta.title).replace(/\\\\/g, ' '));
    if (meta.author) t.push('**' + inline(meta.author).replace(/\s*\\and\b\s*/g, ', ').replace(/\\\\/g, ' · ').replace(/\\thanks\{[^}]*\}/g, '') + '**');
    const d = meta.date === '' && /\\date/.test(src) ? '' : (meta.date || '\\today');
    if (d) t.push('*' + d.replace(/\\today/g, new Date().toISOString().slice(0, 10)) + '*');
    return '\n\n' + t.join('\n\n') + '\n\n';
  });
  body = body.replace(/\\tableofcontents/g, '\n\n[TOC]\n\n');

  // 10. layout noise
  body = body.replace(/\\(?:noindent|centering|raggedright|raggedleft|bigskip|medskip|smallskip|clearpage|newpage|pagebreak|cleardoublepage|small|footnotesize|large|Large|LARGE|huge|Huge|normalsize|tiny|scriptsize|bfseries|itshape|normalfont|hfill|vfill|quad|qquad|printbibliography|appendix|frontmatter|mainmatter|backmatter)(?![A-Za-z])/g, '');
  body = body.replace(/\\(?:vspace|hspace|setlength|addtolength|pagestyle|thispagestyle|bibliographystyle|bibliography|input|include|usepackage|geometry|renewcommand|newcommand|providecommand|setcounter|newtheorem|graphicspath|hypersetup|title|author|date|documentclass|DeclareMathOperator)\*?(?:\[[^\]]*\])?(?:\{[^{}]*\})*/g, '');
  body = body.replace(/\\(?:newline|par)(?![A-Za-z])/g, '\n\n').replace(/\\\\(?:\[[^\]]*\])?/g, HARD_BREAK);
  body = body.replace(/\\(?:today)(?![A-Za-z])/g, new Date().toISOString().slice(0, 10));

  // 11. typography and escapes
  body = convertAccents(body);
  body = body.split('\n').map((line) => {
    if (/^\|[\s:|-]+\|$/.test(line)) return line;
    return line.replace(/``/g, '“').replace(/''/g, '”').replace(/---/g, '—').replace(/--/g, '–').replace(/(^|[^\\])~/g, '$1\u00a0');
  }).join('\n');
  body = body.replace(/\\([&%#_{}$])/g, (m, c) => (c === '$' || c === '_' ? '\\' + c : c));
  // unknown \cmd{text} → text ; unknown bare \cmd → nothing
  for (let i = 0; i < 3; i++) body = body.replace(/\\[A-Za-z]+\*?(?:\[[^\]]*\])?\{([^{}]*)\}/g, '$1');
  body = body.replace(/\\[A-Za-z]+\*?/g, '');
  body = body.replace(/\{([^{}]*)\}/g, '$1');

  // tidy whitespace while code and maths are still placeholders
  body = body.split('\n').map((l) => l.replace(/^ {1,3}(?=\S)/, '').replace(/(\S) {2,}(?=\S)/g, '$1 ').replace(/[ \t]+$/, '')).join('\n');
  body = body.replace(new RegExp(HARD_BREAK + '\\n?', 'g'), '  \n');

  // 12. restore protected pieces
  const restore = (t) => t.replace(new RegExp(NUL + '(\\d+)' + NUL, 'g'), (m, i) => {
    const p = store[Number(i)];
    if (!p) return '';
    if (p.kind === 'display') return '\n\n$$\n' + p.value + '\n$$\n\n';
    if (p.kind === 'inline') return '$' + p.value + '$';
    if (p.kind === 'code') return '\n\n' + p.value + '\n\n';
    return restore(p.value);
  });
  body = restore(body);

  let md = body.replace(/\n{3,}/g, '\n\n').trim() + '\n';
  if (footnotes.length) {
    md += '\n' + footnotes.map((t, i) => '[^' + (i + 1) + ']: ' + restore(inline(t)).trim()).join('\n') + '\n';
  }
  return md;
}

export { texToMarkdown, braceGroup, replaceCommand };
