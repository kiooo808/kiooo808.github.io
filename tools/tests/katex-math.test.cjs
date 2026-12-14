'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Marked } = require('marked');
const { createMarkedMathExtensions } = require('../../lib/katex-math.cjs');

function renderMarkdown(markdown) {
  const parser = new Marked({ gfm: true, breaks: true });
  parser.use({ extensions: createMarkedMathExtensions() });
  return parser.parse(markdown);
}

test('renders inline and block math with $ and \\( / \\[ delimiters', () => {
  const html = renderMarkdown([
    '行内公式 $E = mc^2$ 以及 \\(\\alpha + \\beta = \\gamma\\)。',
    '',
    '$$',
    '\\int_0^\\infty e^{-x^2}\\,\\dd x = \\frac{\\sqrt{\\pi}}{2}',
    '$$',
    '',
    '\\[',
    '\\nabla \\times \\vb{E} = -\\pdv{\\vb{B}}{t}',
    '\\]',
  ].join('\n'));

  assert.equal((html.match(/class="katex"/g) || []).length, 4);
  assert.equal((html.match(/class="katex-block"/g) || []).length, 2);
  assert.doesNotMatch(html, /katex-error/);
  const visible = html.replace(/<annotation[\s\S]*?<\/annotation>/g, '');
  assert.doesNotMatch(visible, /\\alpha|\\pdv|\\vb|\\dd/);
});

test('supports physics macros, mhchem formulas, and physical units without markdown underscore corruption', () => {
  const html = renderMarkdown([
    '导数 $\\dv{y}{x}$，量子态 $\\braket{\\psi_1}{\\phi_2}$，矢量 $\\vu{r}$，矩阵：',
    '',
    '$$',
    'A_{i,j} = \\begin{pmatrix} a_1 & a_2 \\\\ b_1 & b_2 \\end{pmatrix}',
    '$$',
    '',
    '化学与单位：$\\ce{H2O}$ 与 $\\pu{9.8 m/s^2}$。',
  ].join('\n'));

  assert.doesNotMatch(html, /<em>/);
  assert.doesNotMatch(html, /katex-error/);
  assert.match(html, /class="katex"/);
  const visible = html.replace(/<annotation[\s\S]*?<\/annotation>/g, '');
  assert.doesNotMatch(visible, /\\dv|\\braket|\\vu|\\ce|\\pu/);
});

test('does not misinterpret currency amounts or code spans as math', () => {
  const html = renderMarkdown('价格是 $10 到 $20，代码是 `$E = mc^2$`。\n\n```tex\n$$x^2 + y^2$$\n```');
  assert.doesNotMatch(html, /class="katex"/);
  assert.match(html, /\$10 到 \$20/);
  assert.match(html, /<code>\$E = mc\^2\$<\/code>/);
});

test('recovers gracefully from malformed LaTeX syntax', () => {
  const html = renderMarkdown('错误公式 $\\frac{1$ 不应导致构建崩溃。');
  assert.match(html, /katex-error/);
});
