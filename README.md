# Webpage — micro-react

A multi-page website written as JSX components and served as-is: the
[micro-react](https://github.com/NukuHack/micro-react) Rust/WASM runtime
loads `src/**/*.jsx` in the browser and provides the React / React Router
APIs they import (`react`, `react-router-dom` are shimmed by micro-react,
not installed). Every page has routing, the navbar, dark mode and the
modal system. There is no bundler and no build step — GitHub Pages serves
this repo's files directly, and `index.html` boots micro-react from its
deployed WASM build.

## Running it

```bash
npm install   # only needed for the checks below, not to serve the site
npm run dev   # static server on http://localhost:5173, JSX via micro-react
```

## Checks (run on every commit by GitHub Actions)

```bash
npm run verify     # lint + micro-react check + samples check + unit tests
npm run test:e2e   # loads every page in a real browser, desktop and phone (needs: npx playwright install chromium)
npm run hooks      # optional: run the fast checks locally before each commit
```

| Script | What it catches |
|---|---|
| `npm run lint` | oxlint, warnings are errors |
| `npm run check:micro` | Code that is valid JavaScript but that **micro-react's hand-written scanner rejects** at runtime, e.g. `[micro-react] unbalanced '{' hole`. See below. |
| `npm test` | Unit tests for the Markdown and LaTeX engines (`tests/*.test.mjs`) |
| `npm run samples:check` | `src/lib/samples.js` matches the files in `samples/` (`npm run samples` regenerates it) |
| `npm run test:e2e` | Every route through the real micro-react runtime, on a desktop and an iPhone viewport: runtime errors, horizontal overflow, the Document viewer with the Markdown / LaTeX samples |

### micro-react gotchas

The deployed site runs through micro-react (WASM), which finds JSX `{...}` holes,
imports and exports with text heuristics rather than a JS parser. The rules that
follow from that (all enforced by `npm run check:micro`):

- **No apostrophes, quotes, backticks or `//` in JSX text inside a `{...}` hole.**
  `{cond && (<p>can't</p>)}` breaks the page; write `cannot`, or move the text out of the hole.
  (Plain text outside holes, and strings in JS code, are fine.)
- Put spaces around `<` in plain JS (`a < b`, not `a <b`).
- Do not write a regex literal right after `=>` (wrap it in parentheses or use `return`).
- Never start a line inside a template literal or comment with `import ` / `export `,
  and do not write the words `export default` anywhere except the real statement.

## Document viewer: Markdown and LaTeX

`/document` renders GitHub-flavoured Markdown plus:

- **Maths** (KaTeX): `$x$`, `$$..$$`, `\(..\)`, `\[..\]`, `\begin{align}..\end{align}` and friends, a `math` code fence, and `\ce{..}` chemistry (mhchem)
- **Diagrams**: `mermaid` code fences (flowcharts, sequence, gantt, class, state, ER, ...)
- **Tables**: `csv` / `tsv` fences become tables; wide tables scroll on phones
- **Footnotes** `[^1]`, **callouts** (`> [!NOTE]`, `::: warning Title`), `::: details`, definition lists,
  `==mark==`, `++ins++`, `H~2~O`, `x^2^`, `:emoji:`, task lists
- **Front matter**, `[TOC]`, heading anchors
- Output is sanitised (DOMPurify, with a built-in fallback), so opening an untrusted file cannot run scripts

`.tex` files are converted to Markdown and rendered the same way: title block, numbered sections,
numbered equations with working `\ref` / `\eqref`, lists, tables, figures, verbatim and listings,
footnotes, `\cite` + `thebibliography`, accents, and your own `\newcommand` / `\DeclareMathOperator`.
It is an approximate preview, not a TeX engine; **Convert → Markdown** gives you the result as editable text.
DOCX export uses its own Markdown pass and does not understand the maths/diagram syntax yet.

Sources: `src/lib/markdown.js` (engine), `latex.js` (LaTeX converter), `markdownRuntime.js` (browser glue).
Edit the demos in `samples/` and run `npm run samples`.

## Structure

```
src/
  components/   Navbar, Footer, Modal, Layout (shared shell), DataList, CodeBlock
  context/      ModalContext (replaces global ModalOpen/ModalClose)
  hooks/        useDarkMode (DarkReader wrapper), usePersistedState (localStorage)
  pages/        All routed pages
  lib/          Pure logic extracted out of each page: math, search, rendering, physics, parsing, WASM loader
  styles/       Per-page CSS files, (global class names, not CSS modules)
  json/         json data
public/
  assets/       images, and like
  resources/    resources (bigger than asset files)
  wasm/         wasm code
```

## Pages

| Route | Notes |
|---|---|
| `/` | Home — dice cube + polygon animations |
| `/dice` | Canvas 3D dice roller |
| `/weather` | wttr.in lookup |
| `/extra`, `/links` | Simple content lists (share `DataList` component) |
| `/subnet` | IPv4 subnet / VLSM calculator |
| `/code` | Prism.js snippet browser with search |
| `/video` | Custom `<video>` player UI |
| `/document` | Universal document viewer, converter and editor for text formats |
| `/navigator` | Mini-browser: iframe rendering, search aggregator |
| `/animation` | Canvas physics sandbox (gravity, collisions, drag) |
| `/urltable` | URL list manager with groups/search/WASM compression |
| `/test3d` | Canvas 2D wireframe cube + WASD/mouse fly-around |

## Notes

- Dark mode uses [DarkReader](https://github.com/darkreader/darkreader) from a
  CDN `<script>` in `index.html`, `useDarkMode()` just wraps `window.DarkReader.enable()/disable()`.
- A few pages load their own CDN dependencies the same way:
  Prism.js + line-numbers plugin, JSZip + pdf.js eagerly plus
  PapaParse/RTF.js/WebODF/marked/SheetJS/.doc parser lazily.

