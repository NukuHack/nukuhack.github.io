import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as markedLib from 'marked';
import { texToMarkdown } from '../src/lib/latex.js';
import { createMarkdownEngine } from '../src/lib/markdown.js';

const engine = createMarkdownEngine(markedLib);
const paper = readFileSync(new URL('../samples/paper.tex', import.meta.url), 'utf8');

test('sections are numbered and cross references resolve', () => {
  const md = texToMarkdown('\\section{A}\\label{a}\n\\subsection{B}\n\\section{C}\\label{c}\nSee \\ref{c} and \\autoref{a}.');
  // With no \\title, \\section is the top-level heading.
  assert.match(md, /^# 1 A/m);
  assert.match(md, /^## 1\.1 B/m);
  assert.match(md, /^# 2 C/m);
  assert.match(md, /See 2 and Section 1\./);
});

test('equations are numbered with \\tag and \\eqref points at them', () => {
  const md = texToMarkdown('\\begin{equation}\\label{e}x=1\\end{equation} then \\eqref{e}');
  assert.match(md, /x=1 \\tag\{1\}/);
  assert.match(md, /then \(1\)/);
});

test('user macros and operators expand inside maths', () => {
  const md = texToMarkdown('\\newcommand{\\R}{\\mathbb{R}}\\DeclareMathOperator{\\Tr}{Tr}\\begin{document}$x\\in\\R$ and $\\Tr A$\\end{document}');
  assert.match(md, /\$x\\in\\mathbb\{R\}\$/);
  assert.match(md, /\\operatorname\{Tr\}A/);
});

test('inline formatting, accents, escapes, quotes and dashes', () => {
  const md = texToMarkdown('\\textbf{b} \\emph{i} \\texttt{c} Caf\\\'e 5\\% ``q\'\' a--b \\href{http://x.y}{link}');
  assert.equal(md.trim(), '**b** *i* `c` Café 5% “q” a–b [link](http://x.y)');
});

test('lists nest and tables become GFM tables with alignment', () => {
  const md = texToMarkdown('\\begin{itemize}\\item a \\begin{enumerate}\\item x\\item y\\end{enumerate}\\item b\\end{itemize}\n\n'
    + '\\begin{tabular}{lr}\\hline A & B \\\\ \\hline 1 & 2 \\\\\\end{tabular}');
  assert.match(md, /- a/);
  assert.match(md, /\n {4}1\. x/);
  assert.match(md, /\| :--- \| ---: \|/);
  assert.match(md, /\| 1 \| 2 \|/);
});

test('verbatim and maths are never touched by text conversion', () => {
  const md = texToMarkdown('\\begin{verbatim}\\textbf{no} 50% -- x\\end{verbatim}\n\n$a--b \\% c$');
  assert.match(md, /```\n\\textbf\{no\} 50% -- x\n```/);
  assert.match(md, /\$a--b \\% c\$/);
});

test('footnotes and bibliography', () => {
  const md = texToMarkdown('Hi\\footnote{note} \\cite{k}.\n\\begin{thebibliography}{9}\\bibitem{k} A book.\\end{thebibliography}');
  assert.match(md, /Hi\[\^1\]/);
  assert.match(md, /\[\^1\]: note/);
  assert.match(md, /\[\[1\]\(#md-bib-k\)\]/);
  assert.match(md, /## References/);
});

test('comments are removed but \\% survives', () => {
  assert.equal(texToMarkdown('a % hidden\nb \\% shown').trim(), 'a b % shown');
});

test('a full paper converts and renders end to end', () => {
  const md = texToMarkdown(paper);
  const out = engine.render(md);
  assert.equal(out.hasMath, true);
  assert.match(out.html, /md-callout-abstract/);
  assert.match(out.html, /<nav class="md-toc"/);
  assert.match(out.html, /<h2 id="md-1-introduction">/);
  assert.match(out.html, /<table>/);
  assert.match(out.html, /class="md-footnotes"/);
  assert.doesNotMatch(out.html, /\\(?:section|textbf|emph|cite|ref)\b/);
});
