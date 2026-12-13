import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as markedLib from 'marked';
import { createMarkdownEngine } from '../src/lib/markdown.js';

const engine = createMarkdownEngine(markedLib);
const html = (s) => engine.render(s).html;

test('plain GFM still works (tables, task lists, strikethrough)', () => {
  const out = html('| a | b |\n|---|:-:|\n| 1 | 2 |\n\n- [x] done\n\n~~gone~~');
  assert.match(out, /<div class="md-table-wrap"><table>/);
  assert.match(out, /type="checkbox"/);
  assert.match(out, /<del>gone<\/del>/);
});

test('table column alignment is carried into the HTML', () => {
  // The align="..." attributes are what markdown.css keys off; if marked
  // ever stops emitting them, every column silently goes left-aligned.
  const out = html('| L | C | R | D |\n| :--- | :---: | ---: | --- |\n| a | b | c | d |');
  assert.match(out, /<th align="left">L<\/th>/);
  assert.match(out, /<th align="center">C<\/th>/);
  assert.match(out, /<th align="right">R<\/th>/);
  assert.match(out, /<th>D<\/th>/);
  assert.match(out, /<td align="center">b<\/td>/);
  assert.match(out, /<td align="right">c<\/td>/);
});

test('inline math: $..$, \\(..\\), and currency is left alone', () => {
  assert.match(html('Euler: $e^{i\\pi}+1=0$ ok'), /data-tex="e\^\{i\\pi\}\+1=0"/);
  assert.match(html('a \\(x_1\\) b'), /data-tex="x_1"/);
  const money = html('It costs $5 and $10 today');
  assert.doesNotMatch(money, /md-math/);
  assert.match(money, /\$5 and \$10/);
});

test('math is protected from markdown mangling (underscores, stars)', () => {
  const out = html('$a_1 * b_2 * c_3$');
  assert.match(out, /data-tex="a_1 \* b_2 \* c_3"/);
  assert.doesNotMatch(out, /<em>/);
});

test('display math: $$ multi-line, \\[ \\], and align environments', () => {
  assert.match(html('$$\n\\int_0^1 x\\,dx\n$$'), /md-math-block/);
  assert.match(html('\\[ x^2 \\]'), /md-math-block/);
  const env = html('\\begin{align}\na &= b \\\\\nc &= d\n\\end{align}');
  assert.match(env, /md-math-block/);
  assert.match(env, /begin\{align\}/);
  assert.equal(engine.render('$$x$$').hasMath, true);
});

test('unsupported environments are mapped for KaTeX', () => {
  assert.match(html('\\begin{multline}\na\\\\b\n\\end{multline}'), /begin\{gather\}/);
});

test('math inside code is not touched', () => {
  const out = html('`$x$` and\n\n```\n$$y$$\n```');
  assert.doesNotMatch(out, /md-math/);
});

test('```math and ```mermaid fences', () => {
  assert.match(html('```math\nx^2\n```'), /md-math-block/);
  const m = engine.render('```mermaid\ngraph TD; A-->B\n```');
  assert.match(m.html, /class="md-mermaid"/);
  assert.equal(m.hasDiagrams, true);
});

test('csv fence becomes a table, quotes handled', () => {
  const out = html('```csv\nname,note\nAda,"hi, there"\n```');
  assert.match(out, /<th>name<\/th>/);
  assert.match(out, /<td>hi, there<\/td>/);
});

test('footnotes are numbered by first reference and linked back', () => {
  const out = html('A[^b] and B[^a].\n\n[^a]: Alpha\n[^b]: Beta\n');
  assert.match(out, /href="#md-fn-b"[^>]*>1</);
  assert.match(out, /href="#md-fn-a"[^>]*>2</);
  assert.match(out, /<li id="md-fn-b">[\s\S]*Beta/);
});

test('GitHub alerts and ::: containers', () => {
  const alert = html('> [!WARNING]\n> Careful here');
  assert.match(alert, /md-callout-warning/);
  assert.match(alert, /Careful here/);
  const box = html('::: tip Handy\nSome **text**\n:::');
  assert.match(box, /md-callout-tip/);
  assert.match(box, /Handy/);
  assert.match(box, /<strong>text<\/strong>/);
  assert.match(html('::: details More\nhidden\n:::'), /<details class="md-details"><summary>More/);
});

test('definition lists, mark, ins, sub, sup, emoji', () => {
  assert.match(html('Term\n: The meaning'), /<dl><dt>Term<\/dt><dd>The meaning<\/dd><\/dl>/);
  const inline = html('==hi== ++new++ H~2~O x^2^ :rocket:');
  assert.match(inline, /<mark>hi<\/mark>/);
  assert.match(inline, /<ins>new<\/ins>/);
  assert.match(inline, /H<sub>2<\/sub>O/);
  assert.match(inline, /x<sup>2<\/sup>/);
  assert.match(inline, /🚀/);
  assert.match(html('time 12:30:45'), /12:30:45/);
});

test('~~strike~~ is still strikethrough, not subscript', () => {
  assert.match(html('~~old~~'), /<del>old<\/del>/);
});

test('headings get safe prefixed ids, deduped, and [TOC] lists them', () => {
  const r = engine.render('[TOC]\n\n# Title\n\n## Title\n\n## Location');
  assert.deepEqual(r.headings.map((h) => h.id), ['md-title', 'md-title-1', 'md-location']);
  assert.match(r.html, /<nav class="md-toc"/);
  assert.match(r.html, /href="#md-title-1"/);
});

test('front matter is shown as properties, not as a heading', () => {
  const r = engine.render('---\ntitle: Hello\nauthor: Me\n---\n\n# Body');
  assert.match(r.html, /md-frontmatter/);
  assert.match(r.html, /<th>title<\/th><td>Hello<\/td>/);
  assert.equal(r.headings.length, 1);
});

test('dangerous link schemes are neutralised, external links open safely', () => {
  assert.doesNotMatch(html('[x](javascript:alert(1))'), /href="javascript/i);
  assert.match(html('[x](https://example.com)'), /target="_blank" rel="noopener noreferrer"/);
});

test('code blocks keep language label and copy button', () => {
  const out = html('```js\nconst a = 1;\n```');
  assert.match(out, /md-code-lang">js</);
  assert.match(out, /md-code-copy/);
});

test('rendering twice does not leak state between documents', () => {
  engine.render('# A');
  const second = engine.render('# A');
  assert.equal(second.headings[0].id, 'md-a');
});

test('the bundled showcase renders every feature', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../samples/showcase.md', import.meta.url), 'utf8');
  const r = engine.render(src);
  assert.equal(r.hasMath, true);
  assert.equal(r.hasDiagrams, true);
  for (const needle of ['md-frontmatter', 'md-toc', 'md-math-block', 'md-math-inline', 'md-mermaid', 'md-callout-note',
    'md-callout-warning', 'md-callout-tip', 'md-details', 'md-csv', '<dl>', '<mark>', '<ins>', '<sub>', '<sup>', 'md-footnotes', 'language-js']) {
    assert.ok(r.html.includes(needle), 'missing ' + needle);
  }
  assert.match(r.html, /data-tex="\\ce\{2H2 \+ O2 -&gt; 2H2O\}"/);
  assert.doesNotMatch(r.html, /\$5<\/span>/);
});

test('block extensions still interrupt a paragraph (no blank line needed)', () => {
  // Regression guard for the chunk-bounded start() scan in markdown.js:
  // these used to search the whole remaining document at every block,
  // which made large documents render in O(n^2) time.
  assert.match(html('intro text\n::: warning Hi\nbody\n:::\n\nafter'), /md-callout-warning/);
  assert.match(html('intro\nTerm\n: Definition\n\nafter'), /<dl><dt>Term<\/dt><dd>Definition<\/dd><\/dl>/);
  assert.match(html('intro\n$$x^2$$\n\nafter'), /md-math-block/);
  assert.match(html('intro\n\n::: note\nbody\n:::\n'), /md-callout-note/);
});
