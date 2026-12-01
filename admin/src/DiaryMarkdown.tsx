import { useMemo } from "react";
import { marked } from "marked";
import DOMPurify from "dompurify";

const attachment =
  /^\/api\/(?:private-diaries|diary-share)\/media\/[0-9a-f-]{36}$/i;

export function DiaryMarkdown({ body }: { body: string }) {
  const html = useMemo(() => {
    const doc = DOMPurify.sanitize(
      marked.parse(body, { breaks: true, gfm: true, async: false }),
      {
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
        RETURN_DOM_FRAGMENT: true,
      },
    );
    for (const image of doc.querySelectorAll("img")) {
      if (!attachment.test(image.getAttribute("src") || "")) {
        image.replaceWith(document.createTextNode(image.alt || "外链图片"));
      } else {
        image.loading = "lazy";
        image.referrerPolicy = "no-referrer";
      }
    }
    for (const link of doc.querySelectorAll("a")) {
      const href = link.getAttribute("href") || "";
      if (
        !attachment.test(href) &&
        !/^https?:\/\//i.test(href) &&
        !href.startsWith("#")
      ) {
        link.removeAttribute("href");
      } else if (!href.startsWith("#")) {
        link.rel = "noreferrer noopener";
        link.target = "_blank";
      }
    }
    const template = document.createElement("template");
    template.content.append(doc);
    return template.innerHTML;
  }, [body]);

  return (
    <div
      className="diary-markdown"
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
