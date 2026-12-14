import test from "node:test";
import assert from "node:assert/strict";
import {
  parseMarkdownWithMathPlaceholders,
  restoreMathPlaceholders,
} from "../src/math";

test("parses math placeholders and restores KaTeX output after strict sanitization", () => {
  const markdown = [
    "能量 $E = \\hbar\\omega$ 与 \\(\\ket{\\psi}\\)，单位 $\\pu{3.0e8 m/s}$。",
    "",
    "$$",
    "\\pdv{u}{t} = \\alpha \\laplacian u",
    "$$",
    "",
    "<script>alert(1)</script>",
  ].join("\n");

  const parsed = parseMarkdownWithMathPlaceholders(markdown);
  // Simulate strict DOMPurify stripping scripts and inline styles/svgs.
  const stripped = parsed.html.replace(/<script[\s\S]*?<\/script>/gi, "");
  const restored = restoreMathPlaceholders(
    stripped,
    parsed.tokens,
    parsed.nonce,
  );

  assert.doesNotMatch(restored, /<script/i);
  assert.doesNotMatch(restored, /katex-error/);
  assert.equal((restored.match(/class="katex"/g) || []).length, 4);
  assert.equal((restored.match(/class="katex-block"/g) || []).length, 1);
  const visible = restored.replace(/<annotation[\s\S]*?<\/annotation>/g, "");
  assert.doesNotMatch(visible, /\\hbar|\\ket|\\pdv|\\laplacian|\\pu/);
});

test("preserves currency text and fenced code blocks without math rendering", () => {
  const parsed = parseMarkdownWithMathPlaceholders(
    "预算 $100 到 $200，示例 `$a_1 + a_2$`。\n\n```\n\\[E = mc^2\\]\n```",
  );
  assert.equal(parsed.tokens.length, 0);
  const restored = restoreMathPlaceholders(
    parsed.html,
    parsed.tokens,
    parsed.nonce,
  );
  assert.doesNotMatch(restored, /class="katex"/);
  assert.match(restored, /\$100 到 \$200/);
});
