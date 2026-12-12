---
title: Markdown showcase
author: nukuhack
tags: markdown, math, diagrams
---

# Markdown showcase :sparkles:

[TOC]

A tour of what this viewer understands. Everything below is plain text you can edit on the left.

## Maths

Inline maths such as $e^{i\pi} + 1 = 0$ or \(\sum_{k=1}^{n} k = \tfrac{n(n+1)}{2}\) sits in the text, while a price like $5 stays a price.

$$
\int_{-\infty}^{\infty} e^{-x^2}\,dx = \sqrt{\pi}
$$

\begin{align}
\nabla \cdot \mathbf{E} &= \frac{\rho}{\varepsilon_0} \\
\nabla \times \mathbf{B} &= \mu_0 \mathbf{J} + \mu_0\varepsilon_0 \frac{\partial \mathbf{E}}{\partial t}
\end{align}

Chemistry works too: $\ce{2H2 + O2 -> 2H2O}$ and $\ce{CO2 + H2O <=> H2CO3}$.

```math
\begin{pmatrix} a & b \\ c & d \end{pmatrix}^{-1} = \frac{1}{ad-bc}\begin{pmatrix} d & -b \\ -c & a \end{pmatrix}
```

## Diagrams

```mermaid
flowchart LR
  A[Open file] --> B{Format?}
  B -->|md| C[Markdown engine]
  B -->|tex| D[LaTeX converter]
  C --> E[Preview]
  D --> C
```

```mermaid
sequenceDiagram
  participant U as You
  participant V as Viewer
  U->>V: edit text
  V-->>U: live preview
```

## Callouts

> [!NOTE]
> GitHub style alerts are supported.

> [!WARNING]
> Including warnings.

::: tip Custom containers
Use `:::` with a type and a title. They can hold **any** Markdown, even $x^2$.
:::

::: details Click to expand
Hidden until opened.
:::

## Tables

| Left | Centre | Right |
| :--- | :----: | ----: |
| a    |   b    |     c |
| 1    |   2    |     3 |

```csv
city,country,population
Budapest,Hungary,"1,700,000"
Vienna,Austria,"2,000,000"
```

## Text extras

Term
: A definition list entry.

==Highlighted==, ++inserted++, ~~deleted~~, H~2~O, E = mc^2^, and :rocket: emoji.

A footnote reference[^note] and another[^two].

- [x] Task lists
- [ ] Still to do

[^note]: Footnotes are collected at the bottom.
[^two]: Numbered by first appearance, with a link back.

## Code

```js
const sum = (a, b) => a + b;
console.log(sum(2, 3));
```
