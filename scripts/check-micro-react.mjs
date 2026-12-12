#!/usr/bin/env node
// Verifies that every module under src/ can be loaded by micro-react.
//
// The site runs in the browser through micro-react's JSX/module loader, which
// finds `{...}` holes, JSX roots, imports and exports with text heuristics
// instead of a real parser. Real linters (oxlint, eslint) therefore say
// "fine" about code that micro-react then rejects at runtime, e.g.
//   [micro-react] unbalanced '{' hole starting at character offset 33150
// This script parses each file with a real parser (acorn + acorn-jsx) and
// cross-checks the result against a port of micro-react's scanners:
//
//   1. every JSX `{...}` hole must be found, with the same end, by the scanner
//   2. the scanner must find exactly the JSX roots the parser found
//      (no false positives such as `a <b ` in plain JS, none missed)
//   3. the number of import / `export default` statements the text rewriter
//      will see must equal the number of real ones (catches those words
//      sitting inside comments, strings and template literals)
//
// Exit code 1 = at least one problem. Output is formatted so GitHub Actions
// shows each finding as an annotation on the offending line.

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { Parser } from 'acorn';
import jsx from 'acorn-jsx';
import {
  findMatchingBrace, looksLikeJsxStart, skipJsComment, skipJsRegex, skipJsString,
} from './micro-scan.mjs';

const JsxParser = Parser.extend(jsx());
const ROOT = process.cwd();
const TARGETS = process.argv.slice(2).length ? process.argv.slice(2) : ['src'];

function* walk(path) {
  const st = statSync(path);
  if (st.isDirectory()) {
    for (const f of readdirSync(path)) yield* walk(join(path, f));
  } else if (/\.(jsx?|mjs)$/.test(path)) {
    yield path;
  }
}

function lineCol(text, index) {
  const before = text.slice(0, index);
  const line = before.split('\n').length;
  return { line, col: index - before.lastIndexOf('\n') };
}

/** Depth-first walk over an acorn AST. */
function visit(node, fn, parent = null) {
  if (!node || typeof node.type !== 'string') return;
  fn(node, parent);
  for (const key of Object.keys(node)) {
    const v = node[key];
    if (Array.isArray(v)) v.forEach((c) => visit(c, fn, node));
    else if (v && typeof v.type === 'string') visit(v, fn, node);
  }
}

// acorn offsets are UTF-16 code units, the scanner works on code points.
// Convert offsets so both agree even with emoji in the source.
function makeOffsetMap(text) {
  const chars = Array.from(text);
  const cpIndexOfUnit = new Int32Array(text.length + 1);
  let unit = 0;
  chars.forEach((ch, cp) => {
    for (let k = 0; k < ch.length; k++) cpIndexOfUnit[unit + k] = cp;
    unit += ch.length;
  });
  cpIndexOfUnit[text.length] = chars.length;
  return { chars, toCp: (u) => cpIndexOfUnit[u] };
}

function checkFile(file) {
  const problems = [];
  const text = readFileSync(file, 'utf8');
  const report = (unitIndex, msg) => {
    const { line, col } = lineCol(text, unitIndex);
    problems.push({ line, col, msg });
  };

  let ast;
  try {
    ast = JsxParser.parse(text, { ecmaVersion: 'latest', sourceType: 'module', locations: false });
  } catch (err) {
    report(err.pos ?? 0, `cannot parse file: ${err.message}`);
    return problems;
  }

  const { chars, toCp } = makeOffsetMap(text);
  const unitOfCp = [];
  { let u = 0; chars.forEach((ch, cp) => { unitOfCp[cp] = u; u += ch.length; }); }

  // 1. every JSX hole must be balanced for micro-react's scanner.
  const roots = [];
  visit(ast, (node, parent) => {
    const isJsx = node.type === 'JSXElement' || node.type === 'JSXFragment';
    if (isJsx && !(parent && parent.__insideJsx)) roots.push(node);
    if (isJsx || node.type.startsWith('JSX')) node.__insideJsx = true;
    if (parent && parent.__insideJsx && !node.__insideJsx && node.type !== 'JSXEmptyExpression') {
      // JS expression inside a JSX hole may itself contain JSX: that is
      // found by the scanner while it walks the hole, not as a new root.
      node.__insideJsx = true;
    }
    if (node.type === 'JSXExpressionContainer' || node.type === 'JSXSpreadChild'
      || node.type === 'JSXSpreadAttribute') {
      const open = toCp(node.start);
      const close = findMatchingBrace(chars, open);
      const expectedClose = toCp(node.end) - 1;
      if (close === null) {
        report(node.start, "unbalanced '{' hole: micro-react's scanner never finds the closing brace. "
          + "Usually an apostrophe, quote, backtick, '//' or a regex-looking '/' in JSX text or in the hole "
          + '(e.g. "can\'t" inside {cond && (...)}). Reword it, or move that text out of the hole.');
      } else if (close !== expectedClose) {
        report(node.start, `JSX hole is closed at the wrong place by micro-react (it ends at line `
          + `${lineCol(text, unitOfCp[close]).line} instead of line ${lineCol(text, node.end - 1).line}). `
          + 'A string/regex/comment inside the hole confuses its scanner.');
      }
    }
  });

  // 2. JSX roots found by the scanner == roots found by the parser.
  const rootStart = new Map(roots.map((r) => [toCp(r.start), r]));
  const found = new Set();
  const n = chars.length;
  for (let i = 0; i < n;) {
    let next = skipJsComment(chars, i);
    if (next === null) next = skipJsRegex(chars, i);
    if (next === null) next = skipJsString(chars, i);
    if (next !== null) { i = next; continue; }
    if (chars[i] === '<' && looksLikeJsxStart(chars, i)) {
      const real = rootStart.get(i);
      if (real) {
        found.add(i);
        i = toCp(real.end);
        continue;
      }
      report(unitOfCp[i], "micro-react would treat this '<' as the start of a JSX element, "
        + "but it is plain JavaScript (a comparison?). Put spaces around '<'.");
    }
    i++;
  }
  for (const [cp, real] of rootStart) {
    if (!found.has(cp)) {
      report(real.start, 'micro-react does not find this JSX element: its scanner was thrown off '
        + 'earlier in the file by a quote, regex or comment it misreads.');
    }
  }

  // 3. import / export rewriting is textual.
  const realImports = ast.body.filter((s) => s.type === 'ImportDeclaration').length;
  const textImports = text.split('\n').filter((l) => /^\s*import\s/.test(l)).length;
  if (textImports !== realImports) {
    report(0, `micro-react rewrites lines that start with "import " (${textImports} found) but the file `
      + `has ${realImports} real imports: a template literal or comment has a line starting with "import ".`);
  }
  const realDefault = ast.body.filter((s) => s.type === 'ExportDefaultDeclaration').length;
  const textDefault = (text.match(/\bexport\s+default\b/g) || []).length;
  if (textDefault !== realDefault) {
    report(0, `the text "export default" appears ${textDefault}x but the file has ${realDefault} real default `
      + 'export(s): micro-react rewrites the first textual match, even inside a comment or string.');
  }
  const realExportLines = ast.body.filter((s) => s.type.startsWith('Export')).length;
  const textExportLines = text.split('\n').filter((l) => /^\s*export\s/.test(l)).length;
  if (textExportLines > realExportLines) {
    report(0, `${textExportLines} lines start with "export " but only ${realExportLines} are real exports `
      + '(a template literal or comment line?).');
  }
  return problems;
}

let total = 0;
let files = 0;
for (const target of TARGETS) {
  for (const file of walk(join(ROOT, target))) {
    files++;
    const rel = relative(ROOT, file);
    for (const p of checkFile(file)) {
      total++;
      console.log(`::error file=${rel},line=${p.line},col=${p.col},title=micro-react incompatible::${p.msg}`);
      console.log(`${rel}:${p.line}:${p.col}  ${p.msg}`);
    }
  }
}
console.log(total ? `\n${total} micro-react compatibility problem(s) in ${files} file(s).`
  : `micro-react compatibility: ${files} files OK.`);
process.exit(total ? 1 : 0);
