import katex, { type KatexOptions } from "katex";
import "katex/contrib/mhchem";
import { Marked } from "marked";

export const MATH_MACROS: Record<string, string> = {
  "\\dd": "\\mathrm{d}",
  "\\dv": "\\frac{\\mathrm{d}#1}{\\mathrm{d}#2}",
  "\\pdv": "\\frac{\\partial #1}{\\partial #2}",
  "\\fdv": "\\frac{\\delta #1}{\\delta #2}",
  "\\vb": "\\boldsymbol{#1}",
  "\\va": "\\vec{#1}",
  "\\vu": "\\hat{\\boldsymbol{#1}}",
  "\\grad": "\\nabla",
  "\\divergence": "\\nabla\\cdot",
  "\\curl": "\\nabla\\times",
  "\\laplacian": "\\nabla^2",
  "\\bra": "\\langle #1 \\rvert",
  "\\ket": "\\lvert #1 \\rangle",
  "\\braket": "\\langle #1 \\vert #2 \\rangle",
  "\\ketbra": "\\lvert #1 \\rangle\\langle #2 \\rvert",
  "\\mel": "\\langle #1 \\vert #2 \\vert #3 \\rangle",
  "\\expval": "\\langle #1 \\rangle",
  "\\abs": "\\left\\lvert #1 \\right\\rvert",
  "\\norm": "\\left\\lVert #1 \\right\\rVert",
  "\\order": "\\mathcal{O}\\left(#1\\right)",
  "\\eval": "\\left.#1\\right|",
  "\\RR": "\\mathbb{R}",
  "\\CC": "\\mathbb{C}",
  "\\ZZ": "\\mathbb{Z}",
  "\\NN": "\\mathbb{N}",
};

export const KATEX_OPTIONS: KatexOptions = {
  throwOnError: false,
  strict: "ignore",
  trust: false,
  macros: MATH_MACROS,
};

export type MathToken = {
  tex: string;
  displayMode: boolean;
  block: boolean;
};

type MatchedMath = {
  raw: string;
  tex: string;
  displayMode: boolean;
};

function isEscaped(str: string, index: number): boolean {
  let backslashes = 0;
  for (let i = index - 1; i >= 0 && str[i] === "\\"; i--) {
    backslashes++;
  }
  return backslashes % 2 === 1;
}

export function matchBlockMath(src: string): MatchedMath | null {
  const indentMatch = src.match(/^ {0,3}/);
  const start = indentMatch ? indentMatch[0].length : 0;
  const open = src.slice(start, start + 2);
  let close: string;
  if (open === "$$") {
    close = "$$";
  } else if (open === "\\[") {
    close = "\\]";
  } else {
    return null;
  }

  let searchFrom = start + 2;
  while (searchFrom < src.length) {
    const closeIdx = src.indexOf(close, searchFrom);
    if (closeIdx === -1) return null;
    if (isEscaped(src, closeIdx)) {
      searchFrom = closeIdx + 1;
      continue;
    }
    const afterClose = closeIdx + close.length;
    let tailEnd = afterClose;
    while (
      tailEnd < src.length &&
      (src[tailEnd] === " " || src[tailEnd] === "\t")
    ) {
      tailEnd++;
    }
    if (
      tailEnd < src.length &&
      src[tailEnd] !== "\n" &&
      src[tailEnd] !== "\r"
    ) {
      return null;
    }
    if (src[tailEnd] === "\r" && src[tailEnd + 1] === "\n") {
      tailEnd += 2;
    } else if (src[tailEnd] === "\n" || src[tailEnd] === "\r") {
      tailEnd += 1;
    }

    const tex = src.slice(start + 2, closeIdx).trim();
    if (!tex) return null;
    return {
      raw: src.slice(0, tailEnd),
      tex,
      displayMode: true,
    };
  }
  return null;
}

export function matchInlineMath(src: string): MatchedMath | null {
  if (src.startsWith("$$")) {
    let searchFrom = 2;
    while (searchFrom < src.length) {
      const closeIdx = src.indexOf("$$", searchFrom);
      if (closeIdx === -1) return null;
      if (isEscaped(src, closeIdx)) {
        searchFrom = closeIdx + 1;
        continue;
      }
      const body = src.slice(2, closeIdx);
      if (/\n\s*\n/.test(body)) return null;
      const tex = body.trim();
      if (!tex) return null;
      return {
        raw: src.slice(0, closeIdx + 2),
        tex,
        displayMode: true,
      };
    }
    return null;
  }

  if (src.startsWith("\\(")) {
    let searchFrom = 2;
    while (searchFrom < src.length) {
      const closeIdx = src.indexOf("\\)", searchFrom);
      if (closeIdx === -1) return null;
      if (isEscaped(src, closeIdx)) {
        searchFrom = closeIdx + 1;
        continue;
      }
      const body = src.slice(2, closeIdx);
      if (/\n\s*\n/.test(body)) return null;
      const tex = body.trim();
      if (!tex) return null;
      return {
        raw: src.slice(0, closeIdx + 2),
        tex,
        displayMode: false,
      };
    }
    return null;
  }

  if (src.startsWith("\\[")) {
    let searchFrom = 2;
    while (searchFrom < src.length) {
      const closeIdx = src.indexOf("\\]", searchFrom);
      if (closeIdx === -1) return null;
      if (isEscaped(src, closeIdx)) {
        searchFrom = closeIdx + 1;
        continue;
      }
      const body = src.slice(2, closeIdx);
      if (/\n\s*\n/.test(body)) return null;
      const tex = body.trim();
      if (!tex) return null;
      return {
        raw: src.slice(0, closeIdx + 2),
        tex,
        displayMode: true,
      };
    }
    return null;
  }

  if (src.startsWith("$")) {
    if (src.length < 3 || /\s/.test(src[1])) return null;
    for (let i = 1; i < src.length; i++) {
      const ch = src[i];
      if (ch === "\n" || ch === "\r" || ch === "`") return null;
      if (ch === "$" && !isEscaped(src, i)) {
        if (i === 1 || /\s/.test(src[i - 1])) return null;
        const nextChar = src[i + 1];
        if (nextChar && /[0-9]/.test(nextChar)) return null;
        const tex = src.slice(1, i);
        return {
          raw: src.slice(0, i + 1),
          tex,
          displayMode: false,
        };
      }
    }
  }

  return null;
}

export function renderMathToHtml(tex: string, displayMode = false): string {
  return katex.renderToString(tex, {
    ...KATEX_OPTIONS,
    displayMode,
    macros: { ...MATH_MACROS },
  });
}

function makeNonce(): string {
  return (
    Math.random().toString(36).slice(2, 10) +
    Date.now().toString(36).slice(-4)
  ).toUpperCase();
}

export function parseMarkdownWithMathPlaceholders(
  markdown: string,
  options: { breaks?: boolean; gfm?: boolean } = { breaks: true, gfm: true },
): { html: string; tokens: MathToken[]; nonce: string } {
  const tokens: MathToken[] = [];
  const nonce = makeNonce();
  const parser = new Marked({
    breaks: options.breaks ?? true,
    gfm: options.gfm ?? true,
  });

  parser.use({
    extensions: [
      {
        name: "blockMath",
        level: "block",
        start(src: string) {
          const match = src.match(/(?:^|\n) {0,3}(?:\$\$|\\\[)/);
          return match
            ? match.index! + (match[0].startsWith("\n") ? 1 : 0)
            : undefined;
        },
        tokenizer(src: string) {
          const matched = matchBlockMath(src);
          if (!matched) return undefined;
          return {
            type: "blockMath",
            raw: matched.raw,
            tex: matched.tex,
            displayMode: true,
          };
        },
        renderer(token: any) {
          const id = tokens.push({
            tex: String(token.tex),
            displayMode: true,
            block: true,
          }) - 1;
          return `<p>KATEXBLOCK${nonce}X${id}END</p>\n`;
        },
      },
      {
        name: "inlineMath",
        level: "inline",
        start(src: string) {
          const match = src.match(/\$|\\\(|\\\[/);
          return match ? match.index : undefined;
        },
        tokenizer(src: string) {
          const matched = matchInlineMath(src);
          if (!matched) return undefined;
          return {
            type: "inlineMath",
            raw: matched.raw,
            tex: matched.tex,
            displayMode: matched.displayMode,
          };
        },
        renderer(token: any) {
          const id = tokens.push({
            tex: String(token.tex),
            displayMode: Boolean(token.displayMode),
            block: false,
          }) - 1;
          return `KATEXINLINE${nonce}X${id}END`;
        },
      },
    ],
  });

  const html = parser.parse(markdown, { async: false }) as string;
  return { html, tokens, nonce };
}

export function restoreMathPlaceholders(
  sanitizedHtml: string,
  tokens: MathToken[],
  nonce: string,
): string {
  if (!tokens.length) return sanitizedHtml;
  const blockPattern = new RegExp(
    `(?:<p>)?KATEXBLOCK${nonce}X(\\d+)END(?:</p>)?`,
    "g",
  );
  const inlinePattern = new RegExp(`KATEXINLINE${nonce}X(\\d+)END`, "g");

  return sanitizedHtml
    .replace(blockPattern, (full, indexText) => {
      const token = tokens[Number(indexText)];
      if (!token) return full;
      return `<div class="katex-block">${renderMathToHtml(token.tex, true)}</div>`;
    })
    .replace(inlinePattern, (full, indexText) => {
      const token = tokens[Number(indexText)];
      if (!token) return full;
      return renderMathToHtml(token.tex, token.displayMode);
    });
}
