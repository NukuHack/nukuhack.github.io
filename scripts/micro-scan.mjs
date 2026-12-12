// A faithful JavaScript port of the character scanners in micro-react's
// `src/scan.rs` (the WASM runtime that loads this site's .jsx/.js modules in
// the browser). micro-react does not use a real JS parser: it finds `{ ... }`
// holes and JSX roots with these heuristics, so code that is perfectly valid
// JavaScript can still be rejected at runtime. `scripts/check-micro-react.mjs`
// uses this port to catch those cases at commit time.
//
// Keep this file behaviour-identical to scan.rs. All functions work on an
// array of characters (code points), exactly like the Rust version.

const REGEX_PRECEDING_KEYWORDS = new Set([
  'return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void',
  'throw', 'do', 'else', 'yield', 'case', 'await',
]);

const isAlnum = (c) => /^[\p{L}\p{N}]$/u.test(c);
const isIdent = (c) => isAlnum(c) || c === '_' || c === '$';
const isSpace = (c) => /^\s$/u.test(c);

export function skipJsComment(chars, i) {
  const n = chars.length;
  if (chars[i] === '/' && chars[i + 1] === '/') {
    let j = i + 2;
    while (j < n && chars[j] !== '\n') j++;
    return j;
  }
  if (chars[i] === '/' && chars[i + 1] === '*') {
    let j = i + 2;
    while (j < n && !(chars[j] === '*' && chars[j + 1] === '/')) j++;
    return Math.min(j + 2, n);
  }
  return null;
}

function regexAllowedBefore(chars, i) {
  let j = i;
  for (;;) {
    while (j > 0 && isSpace(chars[j - 1])) j--;
    if (j >= 2 && chars[j - 2] === '*' && chars[j - 1] === '/') {
      let k = j - 2;
      let opened = null;
      while (k > 0) {
        k--;
        if (chars[k] === '/' && chars[k + 1] === '*') {
          opened = k;
          break;
        }
      }
      if (opened !== null) {
        j = opened;
        continue;
      }
    }
    break;
  }
  if (j === 0) return true;
  const prev = chars[j - 1];
  if ('(,=:[!&|?{};+-*%^~'.includes(prev)) return true;
  if (isIdent(prev)) {
    let k = j;
    while (k > 0 && isIdent(chars[k - 1])) k--;
    return REGEX_PRECEDING_KEYWORDS.has(chars.slice(k, j).join(''));
  }
  return false;
}

export function skipJsRegex(chars, i) {
  if (chars[i] !== '/' || !regexAllowedBefore(chars, i)) return null;
  const n = chars.length;
  if (chars[i + 1] === '/' || chars[i + 1] === '*') return null;
  let j = i + 1;
  let inClass = false;
  while (j < n) {
    const c = chars[j];
    if (c === '\\') j += 2;
    else if (c === '[') { inClass = true; j++; }
    else if (c === ']' && inClass) { inClass = false; j++; }
    else if (c === '/' && !inClass) {
      j++;
      while (j < n && /^[A-Za-z]$/.test(chars[j])) j++;
      return j;
    } else if (c === '\n') return null;
    else j++;
  }
  return null;
}

export function skipJsString(chars, i) {
  const quote = chars[i];
  if (quote !== "'" && quote !== '"' && quote !== '`') return null;
  const n = chars.length;
  let j = i + 1;
  while (j < n) {
    const c = chars[j];
    if (c === '\\') j += 2;
    else if (c === quote) return j + 1;
    else if (c === '$' && quote === '`' && chars[j + 1] === '{') {
      const close = findMatchingBrace(chars, j + 1);
      j = close === null ? n : close + 1;
    } else j++;
  }
  return n;
}

/** Index of the `}` matching the `{` at `open`, or null (= "unbalanced hole"). */
export function findMatchingBrace(chars, open) {
  const n = chars.length;
  let depth = 0;
  let i = open;
  while (i < n) {
    let next = skipJsComment(chars, i);
    if (next === null) next = skipJsRegex(chars, i);
    if (next === null) next = skipJsString(chars, i);
    if (next !== null) { i = next; continue; }
    const c = chars[i];
    if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) return i;
    }
    i++;
  }
  return null;
}

export function scanTagNameEnd(chars, start) {
  let j = start;
  while (j < chars.length && (/^[A-Za-z0-9]$/.test(chars[j]) || '-_:.'.includes(chars[j]))) j++;
  return j;
}

/** Cheap pre-check micro-react runs before committing to a JSX element parse. */
export function looksLikeJsxStart(chars, i) {
  const c = chars[i + 1];
  if (c === '>') return true;
  if (c !== undefined && (/^[A-Za-z]$/.test(c) || c === '_')) {
    const end = scanTagNameEnd(chars, i + 1);
    const t = chars[end];
    return t !== undefined && (isSpace(t) || t === '/' || t === '>');
  }
  return false;
}
