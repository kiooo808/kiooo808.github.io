import { useMemo } from "react";
import DOMPurify from "dompurify";
import {
  parseMarkdownWithMathPlaceholders,
  restoreMathPlaceholders,
} from "./math";

export const DIARY_ATTACHMENT_PATTERN =
  /^\/api\/(?:private-diaries|diary-share)\/media\/[0-9a-f-]{36}$/i;

export type DiaryMarkdownRenderOptions = {
  exportMode?: boolean;
  imageDataUrls?: Record<string, string>;
};

export function sanitizeDiaryFragment(
  body: string,
  options?: DiaryMarkdownRenderOptions,
): DocumentFragment {
  const parsed = parseMarkdownWithMathPlaceholders(body, {
    breaks: true,
    gfm: true,
  });
  const sanitizedHtml = DOMPurify.sanitize(parsed.html, {
    ALLOWED_TAGS: [
      "a",
      "b",
      "blockquote",
      "br",
      "code",
      "del",
      "details",
      "em",
      "h1",
      "h2",
      "h3",
      "h4",
      "h5",
      "h6",
      "hr",
      "i",
      "img",
      "li",
      "ol",
      "p",
      "pre",
      "s",
      "strong",
      "summary",
      "table",
      "tbody",
      "td",
      "th",
      "thead",
      "tr",
      "ul",
    ],
    ALLOWED_ATTR: ["alt", "href", "src", "title", "start", "open"],
  });
  const template = document.createElement("template");
  template.innerHTML = restoreMathPlaceholders(
    sanitizedHtml,
    parsed.tokens,
    parsed.nonce,
  );
  const doc = template.content;
  const exportMode = !!options?.exportMode;
  const imageDataUrls = options?.imageDataUrls;
  for (const image of doc.querySelectorAll("img")) {
    const src = image.getAttribute("src") || "";
    if (!DIARY_ATTACHMENT_PATTERN.test(src)) {
      image.replaceWith(document.createTextNode(image.alt || "外链图片"));
    } else {
      if (exportMode) {
        const inlined = imageDataUrls?.[src];
        if (inlined) image.setAttribute("src", inlined);
        image.loading = "eager";
        image.decoding = "sync";
      } else {
        image.loading = "lazy";
      }
      image.referrerPolicy = "no-referrer";
    }
  }
  for (const link of doc.querySelectorAll("a")) {
    const href = link.getAttribute("href") || "";
    if (
      !DIARY_ATTACHMENT_PATTERN.test(href) &&
      !/^https?:\/\//i.test(href) &&
      !href.startsWith("#")
    ) {
      link.removeAttribute("href");
    } else if (!href.startsWith("#")) {
      link.rel = "noreferrer noopener";
      link.target = "_blank";
    }
    if (exportMode && DIARY_ATTACHMENT_PATTERN.test(href)) {
      link.classList.add("diary-card-attachment");
    }
  }
  if (exportMode) {
    for (const details of doc.querySelectorAll("details")) {
      details.setAttribute("open", "");
    }
  }
  return doc;
}

export function renderDiaryHtml(
  body: string,
  options?: DiaryMarkdownRenderOptions,
): string {
  const template = document.createElement("template");
  template.content.append(sanitizeDiaryFragment(body, options));
  return template.innerHTML;
}

export function collectDiaryImageUrls(body: string): string[] {
  const fragment = sanitizeDiaryFragment(body);
  const urls = new Set<string>();
  for (const image of fragment.querySelectorAll("img")) {
    const src = image.getAttribute("src") || "";
    if (DIARY_ATTACHMENT_PATTERN.test(src)) urls.add(src);
  }
  return Array.from(urls);
}

export function DiaryMarkdown({ body }: { body: string }) {
  const html = useMemo(() => renderDiaryHtml(body), [body]);

  return (
    <div
      className="diary-markdown"
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
