import {
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  buildImageFileName,
  computeSafeExportScale,
  computeTextSplitRanges,
  defaultDiaryImageOptions,
  DIARY_CARD_PAGE_HEIGHT,
  DIARY_CARD_THEMES,
  DIARY_CARD_WIDTH,
  DiaryCardTheme,
  DiaryImageInput,
  DiaryImageOptions,
  formatDiaryDate,
  formatFooterText,
  paginateBlocks,
  splitLongParagraphText,
} from "./diary-image";
import {
  collectDiaryImageUrls,
  renderDiaryHtml,
  sanitizeDiaryFragment,
} from "./DiaryMarkdown";

type GeneratedImage = {
  index: number;
  url: string;
  blob: Blob;
  filename: string;
  width: number;
  height: number;
};

type InlineWrapper = {
  tag: string;
  attrs: Array<[string, string]>;
};

type InlineRun = {
  text: string;
  wrappers: InlineWrapper[];
};

type InlineSegment =
  | { kind: "image"; element: HTMLImageElement }
  | { kind: "runs"; runs: InlineRun[] };

const BLOCK_GAP = 10;
// 480px card - 36px outer padding - 2px sheet border - 40px sheet padding = 402px
const CARD_SHEET_INNER_HEIGHT = 402;
const CARD_FOOTER_GAP = 10;
const CARD_PAGE_BUFFER = 6;
const MAX_BLOCK_CHARS = 120;
const MAX_PRE_VISUAL_LINES = 8;
const PRE_CHARS_PER_LINE = 34;
const MAX_TABLE_ROWS_PER_CHUNK = 4;

function themeOuterBackground(theme: DiaryCardTheme): string {
  return (
    DIARY_CARD_THEMES.find((item) => item.id === theme)?.cardBg || "#f3eef9"
  );
}

function readBlobAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("图片读取失败。"));
    reader.readAsDataURL(blob);
  });
}

function sameWrapper(a: InlineWrapper, b: InlineWrapper): boolean {
  if (a.tag !== b.tag || a.attrs.length !== b.attrs.length) return false;
  for (let i = 0; i < a.attrs.length; i++) {
    if (a.attrs[i][0] !== b.attrs[i][0] || a.attrs[i][1] !== b.attrs[i][1]) {
      return false;
    }
  }
  return true;
}

function createWrapperElement(wrapper: InlineWrapper): HTMLElement {
  const el = document.createElement(wrapper.tag);
  for (const [name, value] of wrapper.attrs) {
    el.setAttribute(name, value);
  }
  return el;
}

function collectInlineSegments(container: Node): InlineSegment[] {
  const segments: InlineSegment[] = [];
  let currentRuns: InlineRun[] = [];

  const flushRuns = () => {
    if (currentRuns.length > 0) {
      segments.push({ kind: "runs", runs: currentRuns });
      currentRuns = [];
    }
  };

  const walk = (node: Node, wrappers: InlineWrapper[]) => {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === Node.TEXT_NODE) {
        const text = child.textContent || "";
        if (text) currentRuns.push({ text, wrappers });
        continue;
      }
      if (child.nodeType !== Node.ELEMENT_NODE) continue;
      const el = child as HTMLElement;
      const tag = el.tagName.toLowerCase();
      if (tag === "br") {
        flushRuns();
        continue;
      }
      if (
        tag === "img" ||
        el.classList.contains("katex") ||
        el.classList.contains("katex-display")
      ) {
        flushRuns();
        segments.push({
          kind: "image",
          element: el.cloneNode(true) as HTMLImageElement,
        });
        continue;
      }
      const attrs = Array.from(el.attributes).map(
        (attr) => [attr.name, attr.value] as [string, string],
      );
      walk(el, [...wrappers, { tag, attrs }]);
    }
  };

  walk(container, []);
  flushRuns();
  return segments;
}

function buildElementFromRunsRange(
  tagName: "p" | "li",
  runs: InlineRun[],
  rangeStart: number,
  rangeEnd: number,
): HTMLElement {
  const root = document.createElement(tagName);
  const stackWrappers: InlineWrapper[] = [];
  const stackNodes: HTMLElement[] = [root];
  let offset = 0;

  for (const run of runs) {
    const runStart = offset;
    const runEnd = offset + run.text.length;
    offset = runEnd;
    if (runEnd <= rangeStart || runStart >= rangeEnd) continue;
    const sliceStart = Math.max(0, rangeStart - runStart);
    const sliceEnd = Math.min(run.text.length, rangeEnd - runStart);
    const slice = run.text.slice(sliceStart, sliceEnd);
    if (!slice) continue;

    let common = 0;
    while (
      common < stackWrappers.length &&
      common < run.wrappers.length &&
      sameWrapper(stackWrappers[common], run.wrappers[common])
    ) {
      common++;
    }
    stackWrappers.length = common;
    stackNodes.length = common + 1;

    for (let i = common; i < run.wrappers.length; i++) {
      const wrapperEl = createWrapperElement(run.wrappers[i]);
      stackNodes[stackNodes.length - 1].appendChild(wrapperEl);
      stackWrappers.push(run.wrappers[i]);
      stackNodes.push(wrapperEl);
    }
    stackNodes[stackNodes.length - 1].appendChild(
      document.createTextNode(slice),
    );
  }
  return root;
}

function splitInlineRunsToElements(
  tagName: "p" | "li",
  runs: InlineRun[],
  maxChars: number,
): HTMLElement[] {
  const fullText = runs.map((run) => run.text).join("");
  const ranges = computeTextSplitRanges(fullText, maxChars);
  return ranges.map(([start, end]) =>
    buildElementFromRunsRange(tagName, runs, start, end),
  );
}

function splitInlineContainerToParagraphs(
  container: Node,
  maxChars: number,
): string[] {
  const blocks: string[] = [];
  for (const segment of collectInlineSegments(container)) {
    if (segment.kind === "image") {
      const p = document.createElement("p");
      p.appendChild(segment.element);
      blocks.push(p.outerHTML);
      continue;
    }
    for (const p of splitInlineRunsToElements("p", segment.runs, maxChars)) {
      blocks.push(p.outerHTML);
    }
  }
  return blocks;
}

function splitPreElement(pre: HTMLElement): string[] {
  const raw = (pre.textContent || "").replace(/\r\n/g, "\n");
  const lines = raw.split("\n");
  const expanded: string[] = [];
  const maxSingleLineChars = PRE_CHARS_PER_LINE * MAX_PRE_VISUAL_LINES;
  for (const line of lines) {
    if (line.length <= maxSingleLineChars) {
      expanded.push(line);
    } else {
      for (let i = 0; i < line.length; i += maxSingleLineChars) {
        expanded.push(line.slice(i, i + maxSingleLineChars));
      }
    }
  }
  const chunks: string[] = [];
  let buf: string[] = [];
  let visualLines = 0;
  const flush = () => {
    if (!buf.length) return;
    const preEl = document.createElement("pre");
    const codeEl = document.createElement("code");
    codeEl.textContent = buf.join("\n");
    preEl.appendChild(codeEl);
    chunks.push(preEl.outerHTML);
    buf = [];
    visualLines = 0;
  };
  for (const line of expanded) {
    const cost = Math.max(1, Math.ceil(line.length / PRE_CHARS_PER_LINE));
    if (buf.length > 0 && visualLines + cost > MAX_PRE_VISUAL_LINES) {
      flush();
    }
    buf.push(line);
    visualLines += cost;
  }
  flush();
  return chunks.length ? chunks : [pre.outerHTML];
}

function splitTableElement(table: HTMLElement): string[] {
  const thead = table.querySelector("thead");
  const bodyRows = Array.from(
    table.querySelectorAll("tbody > tr"),
  );
  const rows = bodyRows.length
    ? bodyRows
    : Array.from(table.querySelectorAll("tr")).filter(
        (tr) => !thead || !thead.contains(tr),
      );
  if (rows.length <= MAX_TABLE_ROWS_PER_CHUNK) return [table.outerHTML];
  const chunks: string[] = [];
  for (let i = 0; i < rows.length; i += MAX_TABLE_ROWS_PER_CHUNK) {
    const nextTable = document.createElement("table");
    if (thead) nextTable.appendChild(thead.cloneNode(true));
    const tbody = document.createElement("tbody");
    for (const row of rows.slice(i, i + MAX_TABLE_ROWS_PER_CHUNK)) {
      tbody.appendChild(row.cloneNode(true));
    }
    nextTable.appendChild(tbody);
    chunks.push(nextTable.outerHTML);
  }
  return chunks;
}

const BLOCK_CHILD_TAGS = new Set([
  "P",
  "UL",
  "OL",
  "BLOCKQUOTE",
  "PRE",
  "TABLE",
  "HR",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "DETAILS",
]);

function splitListElement(list: HTMLElement, maxChars: number): string[] {
  const tag = list.tagName === "OL" ? "ol" : "ul";
  const baseStart =
    tag === "ol" ? Number(list.getAttribute("start") || "1") || 1 : 1;
  const items = Array.from(list.children).filter(
    (child): child is HTMLElement => child.tagName === "LI",
  );
  if (!items.length) return [list.outerHTML];

  const blocks: string[] = [];
  items.forEach((item, index) => {
    const hasNestedBlocks = Array.from(item.children).some((child) =>
      BLOCK_CHILD_TAGS.has(child.tagName),
    );
    const liChunks: HTMLElement[] = [];
    if (!hasNestedBlocks) {
      for (const segment of collectInlineSegments(item)) {
        if (segment.kind === "image") {
          const li = document.createElement("li");
          li.appendChild(segment.element);
          liChunks.push(li);
        } else {
          liChunks.push(
            ...splitInlineRunsToElements("li", segment.runs, maxChars),
          );
        }
      }
    } else {
      const innerHtmlBlocks = collectSplitBlocksFromNodes(
        item.childNodes,
        maxChars,
      );
      for (const html of innerHtmlBlocks) {
        const li = document.createElement("li");
        li.innerHTML = html;
        liChunks.push(li);
      }
    }
    if (!liChunks.length) {
      liChunks.push(item.cloneNode(true) as HTMLElement);
    }
    liChunks.forEach((li, chunkIdx) => {
      const wrapper = document.createElement(tag);
      wrapper.className =
        chunkIdx === 0
          ? "diary-export-list-chunk"
          : "diary-export-list-chunk diary-export-list-cont";
      if (tag === "ol" && chunkIdx === 0) {
        wrapper.setAttribute("start", String(baseStart + index));
      }
      wrapper.appendChild(li);
      blocks.push(wrapper.outerHTML);
    });
  });
  return blocks;
}

function collectSplitBlocksFromNodes(
  nodes: NodeListOf<ChildNode> | ChildNode[],
  maxChars: number,
): string[] {
  const blocks: string[] = [];
  for (const node of Array.from(nodes)) {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = node.textContent?.trim();
      if (!text) continue;
      for (const part of splitLongParagraphText(text, maxChars)) {
        const p = document.createElement("p");
        p.textContent = part;
        blocks.push(p.outerHTML);
      }
      continue;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) continue;
    const element = node as HTMLElement;
    const tag = element.tagName;
    if (tag === "P") {
      if (element.querySelector(".katex") && !element.querySelector("img")) {
        blocks.push(element.outerHTML);
      } else {
        blocks.push(...splitInlineContainerToParagraphs(element, maxChars));
      }
      continue;
    }
    if (tag === "UL" || tag === "OL") {
      blocks.push(...splitListElement(element, maxChars));
      continue;
    }
    if (tag === "BLOCKQUOTE") {
      const inner = collectSplitBlocksFromNodes(
        element.childNodes,
        Math.max(90, maxChars - 16),
      );
      if (!inner.length) {
        blocks.push(element.outerHTML);
      } else {
        for (const html of inner) {
          const bq = document.createElement("blockquote");
          bq.className = "diary-export-quote-chunk";
          bq.innerHTML = html;
          blocks.push(bq.outerHTML);
        }
      }
      continue;
    }
    if (tag === "PRE") {
      blocks.push(...splitPreElement(element));
      continue;
    }
    if (tag === "TABLE") {
      blocks.push(...splitTableElement(element));
      continue;
    }
    if (tag === "DETAILS") {
      const summary = element.querySelector(":scope > summary");
      const restNodes = Array.from(element.childNodes).filter(
        (child) => child !== summary,
      );
      if (summary) {
        const p = document.createElement("p");
        const strong = document.createElement("strong");
        strong.textContent = summary.textContent?.trim() || "";
        if (strong.textContent) {
          p.appendChild(strong);
          blocks.push(p.outerHTML);
        }
      }
      blocks.push(...collectSplitBlocksFromNodes(restNodes, maxChars));
      continue;
    }
    blocks.push(element.outerHTML);
  }
  return blocks;
}

function buildHtmlBlocks(
  body: string,
  imageDataUrls: Record<string, string>,
  splitParagraphs: boolean,
): string[] {
  const fragment = sanitizeDiaryFragment(body, {
    exportMode: true,
    imageDataUrls,
  });
  if (splitParagraphs) {
    return collectSplitBlocksFromNodes(fragment.childNodes, MAX_BLOCK_CHARS);
  }
  const blocks: string[] = [];
  for (const node of Array.from(fragment.childNodes)) {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = node.textContent?.trim();
      if (!text) continue;
      const p = document.createElement("p");
      p.textContent = text;
      blocks.push(p.outerHTML);
      continue;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) continue;
    blocks.push((node as HTMLElement).outerHTML);
  }
  return blocks;
}

function ScaledCardFrame({
  scale,
  naturalHeight,
  children,
}: {
  scale: number;
  naturalHeight: number;
  children: ReactNode;
}) {
  const scaled = scale < 0.999;
  const width = scaled
    ? Math.round(DIARY_CARD_WIDTH * scale)
    : DIARY_CARD_WIDTH;
  const height =
    scaled && naturalHeight > 0 ? Math.ceil(naturalHeight * scale) : undefined;
  return (
    <div className="diary-export-scale-frame" style={{ width, height }}>
      <div
        className="diary-export-scale-inner"
        style={
          scaled
            ? { width: DIARY_CARD_WIDTH, transform: `scale(${scale})` }
            : { width: DIARY_CARD_WIDTH }
        }
      >
        {children}
      </div>
    </div>
  );
}

async function waitForCardImages(node: HTMLElement): Promise<void> {
  const images = Array.from(node.querySelectorAll("img"));
  await Promise.all(
    images.map(async (img) => {
      if (!img.complete) {
        await new Promise<void>((resolve) => {
          img.addEventListener("load", () => resolve(), { once: true });
          img.addEventListener("error", () => resolve(), { once: true });
        });
      }
      if (typeof img.decode === "function") {
        await img.decode().catch(() => {});
      }
    }),
  );
  if (document.fonts?.ready) {
    await document.fonts.ready.catch(() => {});
  }
}

function triggerDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function canCopyImage(): boolean {
  return (
    typeof navigator !== "undefined" &&
    typeof navigator.clipboard?.write === "function" &&
    typeof ClipboardItem !== "undefined"
  );
}

function canShareFiles(): boolean {
  return (
    typeof navigator !== "undefined" &&
    typeof navigator.share === "function" &&
    typeof navigator.canShare === "function"
  );
}

export function DiaryImageExport({
  diary,
  onClose,
}: {
  diary: DiaryImageInput;
  onClose: () => void;
}) {
  const [options, setOptions] = useState<DiaryImageOptions>(() =>
    defaultDiaryImageOptions(document.documentElement.dataset.theme === "dark"),
  );
  const [imageDataUrls, setImageDataUrls] = useState<Record<string, string>>(
    {},
  );
  const [loadingImages, setLoadingImages] = useState(false);
  const [imageWarning, setImageWarning] = useState("");
  const [measureVersion, setMeasureVersion] = useState(0);
  const [previewScale, setPreviewScale] = useState(1);
  const [pages, setPages] = useState<number[][]>([[]]);
  const [longHeight, setLongHeight] = useState(0);
  const [exporting, setExporting] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [generated, setGenerated] = useState<GeneratedImage[]>([]);
  const [mobileControlsOpen, setMobileControlsOpen] = useState(false);

  const stageRef = useRef<HTMLDivElement>(null);
  const longCardRef = useRef<HTMLDivElement>(null);
  const pagedCardRefs = useRef<(HTMLDivElement | null)[]>([]);
  const measureHeaderRef = useRef<HTMLDivElement>(null);
  const measureContHeaderRef = useRef<HTMLDivElement>(null);
  const measureFooterRef = useRef<HTMLDivElement>(null);
  const measureBlocksRef = useRef<HTMLDivElement>(null);
  const generatedRef = useRef<GeneratedImage[]>([]);
  generatedRef.current = generated;
  const mobileControlsOpenRef = useRef(false);
  mobileControlsOpenRef.current = mobileControlsOpen;

  const revokeGenerated = useCallback((items: GeneratedImage[]) => {
    for (const item of items) URL.revokeObjectURL(item.url);
  }, []);

  useEffect(() => {
    const background =
      document.querySelector<HTMLElement>(".studio") ||
      document.querySelector<HTMLElement>(".diary-reader");
    if (background) background.inert = true;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (
          mobileControlsOpenRef.current &&
          window.matchMedia("(max-width: 860px)").matches
        ) {
          setMobileControlsOpen(false);
          return;
        }
        onClose();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      if (background) background.inert = false;
      document.body.style.overflow = prevOverflow;
      document.removeEventListener("keydown", onKeyDown);
      revokeGenerated(generatedRef.current);
    };
  }, [onClose, revokeGenerated]);

  // Scale the 360px preview card proportionally on narrow viewports without altering its true export width.
  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const update = () => {
      const style = getComputedStyle(stage);
      const paddingX =
        (parseFloat(style.paddingLeft) || 0) +
        (parseFloat(style.paddingRight) || 0);
      const available = Math.max(180, stage.clientWidth - paddingX);
      const nextScale =
        available < DIARY_CARD_WIDTH
          ? Math.max(
              0.5,
              Math.floor((available / DIARY_CARD_WIDTH) * 1000) / 1000,
            )
          : 1;
      setPreviewScale((prev) => (prev === nextScale ? prev : nextScale));
    };
    update();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(update);
    observer.observe(stage);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    stageRef.current?.scrollTo({ top: 0 });
  }, [options.layout]);

  useEffect(() => {
    let active = true;
    const urls = collectDiaryImageUrls(diary.body);
    if (!urls.length) {
      setImageDataUrls({});
      setImageWarning("");
      setLoadingImages(false);
      return;
    }
    setLoadingImages(true);
    setImageWarning("");
    void (async () => {
      const next: Record<string, string> = {};
      let failed = 0;
      await Promise.all(
        urls.map(async (url) => {
          try {
            const response = await fetch(url, { credentials: "same-origin" });
            if (!response.ok) {
              failed++;
              return;
            }
            next[url] = await readBlobAsDataUrl(await response.blob());
          } catch {
            failed++;
          }
        }),
      );
      if (!active) return;
      setImageDataUrls(next);
      setLoadingImages(false);
      if (failed > 0) {
        setImageWarning(
          `有 ${failed} 张私密配图读取失败，导出时可能无法显示，请检查登录状态后重试。`,
        );
      }
      setMeasureVersion((v) => v + 1);
    })();
    return () => {
      active = false;
    };
  }, [diary.body]);

  // Clear previously generated previews when layout or style changes.
  useEffect(() => {
    setGenerated((prev) => {
      revokeGenerated(prev);
      return [];
    });
    setStatus("");
    setError("");
  }, [options, diary, revokeGenerated]);

  const longHtml = useMemo(
    () =>
      renderDiaryHtml(diary.body, {
        exportMode: true,
        imageDataUrls,
      }),
    [diary.body, imageDataUrls],
  );

  const pagedBlocks = useMemo(
    () => buildHtmlBlocks(diary.body, imageDataUrls, true),
    [diary.body, imageDataUrls],
  );

  const dateText = formatDiaryDate(diary.date, options.dateStyle);
  const footerText = options.showFooter
    ? formatFooterText(options.signature, diary.date)
    : "";
  const titleText = diary.title.trim() || "无题日记";
  const showTags = options.showTags && diary.tags.length > 0;
  const showDescription = options.showDescription && !!diary.description.trim();

  // Measure long card height for WeChat compression tips and responsive preview frame height.
  useLayoutEffect(() => {
    if (options.layout !== "long") return;
    const node = longCardRef.current;
    if (!node) return;
    const update = () => {
      const next = Math.ceil(node.offsetHeight);
      if (next > 0) setLongHeight((prev) => (prev === next ? prev : next));
    };
    update();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => observer.disconnect();
  }, [options, longHtml, measureVersion]);

  // Measure block heights for 3:4 auto-pagination.
  useLayoutEffect(() => {
    if (options.layout !== "cards") return;
    const headerHeight = Math.ceil(
      measureHeaderRef.current?.getBoundingClientRect().height || 0,
    );
    const contHeaderHeight = Math.ceil(
      measureContHeaderRef.current?.getBoundingClientRect().height || 0,
    );
    const footerHeight = Math.ceil(
      measureFooterRef.current?.getBoundingClientRect().height || 0,
    );
    const container = measureBlocksRef.current;
    if (!container) {
      setPages([[]]);
      return;
    }
    const heights = Array.from(container.children).map((child) =>
      Math.ceil((child as HTMLElement).getBoundingClientRect().height),
    );
    const firstCapacity = Math.max(
      80,
      CARD_SHEET_INNER_HEIGHT -
        headerHeight -
        footerHeight -
        CARD_FOOTER_GAP -
        CARD_PAGE_BUFFER,
    );
    const nextCapacity = Math.max(
      120,
      CARD_SHEET_INNER_HEIGHT -
        contHeaderHeight -
        footerHeight -
        CARD_FOOTER_GAP -
        CARD_PAGE_BUFFER,
    );
    setPages(paginateBlocks(heights, firstCapacity, nextCapacity, BLOCK_GAP));
  }, [
    options.layout,
    options.font,
    options.theme,
    options.dateStyle,
    options.showTags,
    options.showDescription,
    options.showFooter,
    options.signature,
    pagedBlocks,
    measureVersion,
  ]);

  useEffect(() => {
    if (options.layout !== "cards") return;
    const container = measureBlocksRef.current;
    let active = true;
    const tasks: Promise<unknown>[] = [];
    if (container && container.querySelector("img")) {
      tasks.push(waitForCardImages(container));
    } else if (document.fonts?.ready) {
      tasks.push(document.fonts.ready.catch(() => {}));
    }
    if (!tasks.length) return;
    void Promise.all(tasks).then(() => {
      if (active) setMeasureVersion((v) => v + 1);
    });
    return () => {
      active = false;
    };
  }, [options.layout, options.font, pagedBlocks]);

  const longScaleInfo = useMemo(
    () =>
      computeSafeExportScale(
        DIARY_CARD_WIDTH,
        Math.max(longHeight, DIARY_CARD_PAGE_HEIGHT),
      ),
    [longHeight],
  );

  function updateOptions(patch: Partial<DiaryImageOptions>) {
    setOptions((current) => ({ ...current, ...patch }));
  }

  async function renderNodeToBlob(
    node: HTMLElement,
    format: DiaryImageOptions["format"],
  ): Promise<{ blob: Blob; width: number; height: number }> {
    await waitForCardImages(node);
    const width = node.offsetWidth || DIARY_CARD_WIDTH;
    const height = node.offsetHeight || DIARY_CARD_PAGE_HEIGHT;
    const { scale, outputWidth, outputHeight } = computeSafeExportScale(
      width,
      height,
    );
    const { domToBlob } = await import("modern-screenshot");
    const blob = await domToBlob(node, {
      scale,
      width,
      height,
      type: format === "jpeg" ? "image/jpeg" : "image/png",
      quality: format === "jpeg" ? 0.92 : 1,
      backgroundColor: themeOuterBackground(options.theme),
      font: false,
      fetch: {
        requestInit: { credentials: "same-origin" },
      },
    });
    if (!blob) throw new Error("图片生成失败，请稍后重试。");
    return { blob, width: outputWidth, height: outputHeight };
  }

  function getTargetNodes(): HTMLElement[] {
    if (options.layout === "long") {
      return longCardRef.current ? [longCardRef.current] : [];
    }
    return pages
      .map((_, index) => pagedCardRefs.current[index])
      .filter((node): node is HTMLDivElement => !!node);
  }

  async function generateImages(
    mode: "download" | "preview" | "share",
  ): Promise<void> {
    if (exporting || loadingImages) return;
    const nodes = getTargetNodes();
    if (!nodes.length) return;
    setExporting(true);
    setError("");
    setStatus(
      nodes.length > 1
        ? `正在生成第 1 / ${nodes.length} 张…`
        : "正在生成高清图片…",
    );
    try {
      const results: GeneratedImage[] = [];
      for (let i = 0; i < nodes.length; i++) {
        if (nodes.length > 1) {
          setStatus(`正在生成第 ${i + 1} / ${nodes.length} 张…`);
        }
        const { blob, width, height } = await renderNodeToBlob(
          nodes[i],
          options.format,
        );
        const filename = buildImageFileName(
          diary.title,
          diary.date,
          options.format,
          i,
          nodes.length,
        );
        results.push({
          index: i,
          url: URL.createObjectURL(blob),
          blob,
          filename,
          width,
          height,
        });
      }
      setGenerated((prev) => {
        revokeGenerated(prev);
        return results;
      });

      if (mode === "download") {
        for (let i = 0; i < results.length; i++) {
          triggerDownload(results[i].blob, results[i].filename);
          if (i + 1 < results.length) {
            await new Promise((resolve) => setTimeout(resolve, 220));
          }
        }
        setStatus(
          results.length > 1
            ? `已生成并下载全部 ${results.length} 张 3:4 卡片（预览区顶部也可长按单张保存）。`
            : `已下载图片（${results[0].width}×${results[0].height}px），手机端也可在预览区顶部长按保存。`,
        );
      } else if (mode === "share") {
        const files = results.map(
          (item) =>
            new File([item.blob], item.filename, { type: item.blob.type }),
        );
        if (canShareFiles() && navigator.canShare({ files })) {
          await navigator.share({
            title: titleText,
            files,
          });
          setStatus("已调起系统分享。");
        } else {
          setMobileControlsOpen(false);
          stageRef.current?.scrollTo({ top: 0, behavior: "smooth" });
          setStatus("当前浏览器不支持直接分享文件，已生成图片置于预览区顶部供保存。");
        }
      } else {
        setMobileControlsOpen(false);
        stageRef.current?.scrollTo({ top: 0, behavior: "smooth" });
        setStatus(
          results.length > 1
            ? `已生成 ${results.length} 张图片，已在预览区顶部展示，可长按保存到相册。`
            : `已生成图片（${results[0].width}×${results[0].height}px），已在预览区顶部展示，可长按保存。`,
        );
      }
    } catch (e) {
      if ((e as DOMException)?.name === "AbortError") {
        setStatus("已取消分享。");
      } else {
        setError((e as Error).message || "导出图片失败，请重试。");
        setStatus("");
      }
    } finally {
      setExporting(false);
    }
  }

  async function copyNodeImage(node: HTMLElement | null, label?: string) {
    if (exporting || loadingImages || !node) return;
    if (!canCopyImage()) {
      setError("当前浏览器不支持直接复制图片，请点击下载或生成后长按保存。");
      return;
    }
    setExporting(true);
    setError("");
    setStatus(label ? `正在复制${label}…` : "正在复制图片…");
    try {
      // Clipboard API reliably supports image/png across desktop browsers.
      const { blob } = await renderNodeToBlob(node, "png");
      await navigator.clipboard.write([
        new ClipboardItem({ "image/png": blob }),
      ]);
      setStatus(
        (label ? `已复制${label}` : "已复制高清图片") +
          "到剪贴板，可直接粘贴到微信发送。",
      );
    } catch (e) {
      setError(
        "复制失败：" + ((e as Error).message || "请尝试改用下载图片。"),
      );
      setStatus("");
    } finally {
      setExporting(false);
    }
  }

  async function downloadSinglePage(index: number) {
    const node = pagedCardRefs.current[index];
    if (exporting || loadingImages || !node) return;
    setExporting(true);
    setError("");
    setStatus(`正在导出第 ${index + 1} 张…`);
    try {
      const { blob } = await renderNodeToBlob(node, options.format);
      const filename = buildImageFileName(
        diary.title,
        diary.date,
        options.format,
        index,
        pages.length,
      );
      triggerDownload(blob, filename);
      setStatus(`已下载第 ${index + 1} / ${pages.length} 张。`);
    } catch (e) {
      setError((e as Error).message || "导出失败。");
      setStatus("");
    } finally {
      setExporting(false);
    }
  }

  const cardThemeClass = `diary-export-card diary-export-theme-${options.theme} diary-export-font-${options.font}`;
  const scaledCardWidth = Math.round(DIARY_CARD_WIDTH * previewScale);
  const currentThemeLabel =
    DIARY_CARD_THEMES.find((item) => item.id === options.theme)?.label || "";
  const mobileSummary =
    options.layout === "cards"
      ? `3:4 · ${pages.length} 张 · ${currentThemeLabel}`
      : longScaleInfo.longWarning
        ? `经典长图 · 建议 3:4`
        : `经典长图 · ${currentThemeLabel}`;

  function renderHeader() {
    return (
      <header className="diary-export-card-head">
        {dateText && <p className="diary-export-date">{dateText}</p>}
        <h3 className="diary-export-title">{titleText}</h3>
        {showTags && (
          <div className="diary-export-tags">
            {diary.tags.map((tag) => (
              <span key={tag} className="diary-export-tag">
                # {tag}
              </span>
            ))}
          </div>
        )}
        {showDescription && (
          <p className="diary-export-desc">{diary.description.trim()}</p>
        )}
      </header>
    );
  }

  function renderFooter(pageIndex?: number, totalPages?: number) {
    const showPage = totalPages !== undefined && totalPages > 1;
    if (!footerText && !showPage) return null;
    return (
      <footer className="diary-export-card-foot">
        <span className="diary-export-signature">
          {footerText && (
            <>
              <span className="diary-export-dot" aria-hidden="true" />
              {footerText}
            </>
          )}
        </span>
        {showPage && pageIndex !== undefined && (
          <span className="diary-export-page-num">
            {pageIndex + 1} / {totalPages}
          </span>
        )}
      </footer>
    );
  }

  const dialog = (
    <div
      className="overlay"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        className="diary-export-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="导出日记为图片"
      >
        <header className="diary-export-header">
          <div>
            <h2>导出日记图片</h2>
            <p>纯本地渲染，适合直接发朋友圈或保存留念。</p>
          </div>
          <button type="button" onClick={onClose} autoFocus>
            关闭
          </button>
        </header>

        <div className="diary-export-workspace">
          <div
            ref={stageRef}
            className="diary-export-stage"
            aria-label="图片预览区"
          >
            {loadingImages && (
              <p role="status" className="diary-export-hint">
                正在加载日记中的私密配图…
              </p>
            )}
            {imageWarning && (
              <p role="alert" className="warning">
                {imageWarning}
              </p>
            )}
            {generated.length > 0 && (
              <section
                className="diary-export-output"
                aria-label="已生成的图片"
              >
                <div className="diary-export-output-head">
                  <h3>已生成图片（手机端可直接长按保存）</h3>
                  <button
                    type="button"
                    onClick={() => {
                      setGenerated((prev) => {
                        revokeGenerated(prev);
                        return [];
                      });
                    }}
                  >
                    收起
                  </button>
                </div>
                <div className="diary-export-output-list">
                  {generated.map((item) => (
                    <figure
                      key={item.index}
                      className="diary-export-output-item"
                    >
                      <img src={item.url} alt={item.filename} />
                      <figcaption>
                        <span>
                          {generated.length > 1
                            ? `第 ${item.index + 1} 张 · `
                            : ""}
                          {item.width}×{item.height}px
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            triggerDownload(item.blob, item.filename)
                          }
                        >
                          保存
                        </button>
                      </figcaption>
                    </figure>
                  ))}
                </div>
              </section>
            )}

            {options.layout === "long" ? (
              <div className="diary-export-preview-single">
                <ScaledCardFrame
                  scale={previewScale}
                  naturalHeight={longHeight}
                >
                  <div
                    ref={longCardRef}
                    className={cardThemeClass}
                    style={{ width: DIARY_CARD_WIDTH }}
                  >
                    <div className="diary-export-sheet">
                      {renderHeader()}
                      <div
                        className="diary-export-body"
                        dangerouslySetInnerHTML={{
                          __html:
                            longHtml ||
                            '<p class="diary-export-empty">（暂无正文内容）</p>',
                        }}
                      />
                      {renderFooter()}
                    </div>
                  </div>
                </ScaledCardFrame>
              </div>
            ) : (
              <div className="diary-export-preview-grid">
                {pages.map((blockIndices, pageIndex) => (
                  <div
                    key={pageIndex}
                    className="diary-export-page-slot"
                    style={{ width: scaledCardWidth }}
                  >
                    <div className="diary-export-page-bar">
                      <span>
                        第 {pageIndex + 1} / {pages.length} 张 · 3:4
                      </span>
                      <div className="diary-export-page-actions">
                        <button
                          type="button"
                          disabled={exporting || loadingImages}
                          onClick={() => void downloadSinglePage(pageIndex)}
                        >
                          下载此张
                        </button>
                        {canCopyImage() && (
                          <button
                            type="button"
                            disabled={exporting || loadingImages}
                            onClick={() =>
                              void copyNodeImage(
                                pagedCardRefs.current[pageIndex],
                                `第 ${pageIndex + 1} 张`,
                              )
                            }
                          >
                            复制
                          </button>
                        )}
                      </div>
                    </div>
                    <ScaledCardFrame
                      scale={previewScale}
                      naturalHeight={DIARY_CARD_PAGE_HEIGHT}
                    >
                      <div
                        ref={(el) => {
                          pagedCardRefs.current[pageIndex] = el;
                        }}
                        className={`${cardThemeClass} diary-export-card--paged`}
                        style={{
                          width: DIARY_CARD_WIDTH,
                          height: DIARY_CARD_PAGE_HEIGHT,
                        }}
                      >
                        <div className="diary-export-sheet">
                          {pageIndex === 0 ? (
                            renderHeader()
                          ) : (
                            <div className="diary-export-cont-head">
                              <span>{titleText}</span>
                              {dateText && <small>{dateText}</small>}
                            </div>
                          )}
                          <div className="diary-export-body">
                            {blockIndices.length > 0 ? (
                              blockIndices.map((idx) => (
                                <div
                                  key={idx}
                                  className="diary-export-block"
                                  dangerouslySetInnerHTML={{
                                    __html: pagedBlocks[idx] || "",
                                  }}
                                />
                              ))
                            ) : pageIndex === 0 ? (
                              <p className="diary-export-empty">
                                （暂无正文内容）
                              </p>
                            ) : null}
                          </div>
                          {renderFooter(pageIndex, pages.length)}
                        </div>
                      </div>
                    </ScaledCardFrame>
                  </div>
                ))}
              </div>
            )}
          </div>

          {mobileControlsOpen && (
            <div
              className="diary-export-sheet-backdrop"
              aria-hidden="true"
              onClick={() => setMobileControlsOpen(false)}
            />
          )}

          <aside
            className={`diary-export-sidebar${mobileControlsOpen ? " is-open" : ""}`}
            aria-label="样式与导出设置"
          >
            <div className="diary-export-sheet-bar">
              <button
                type="button"
                className="diary-export-sheet-toggle"
                aria-expanded={mobileControlsOpen}
                aria-controls="diary-export-controls-panel"
                onClick={() => setMobileControlsOpen((open) => !open)}
              >
                <span className="diary-export-sheet-title">
                  <strong>样式设置</strong>
                  <small>{mobileSummary}</small>
                </span>
                <span className="diary-export-sheet-chevron" aria-hidden="true">
                  {mobileControlsOpen ? "收起 ▾" : "展开 ▴"}
                </span>
              </button>
              {!mobileControlsOpen && (
                <button
                  type="button"
                  className="primary diary-export-quick-download"
                  disabled={exporting || loadingImages}
                  onClick={() => void generateImages("download")}
                >
                  {exporting
                    ? "生成中…"
                    : options.layout === "cards" && pages.length > 1
                      ? `下载(${pages.length})`
                      : "下载"}
                </button>
              )}
            </div>
            {!mobileControlsOpen && (error || status) && (
              <p
                role={error ? "alert" : "status"}
                className={`diary-export-sheet-status ${error ? "warning" : "diary-notice"}`}
              >
                {error || status}
              </p>
            )}

            <div
              id="diary-export-controls-panel"
              className="diary-export-controls"
            >
              <div className="diary-export-group">
                <span className="diary-export-label">排版模式</span>
                <div className="diary-export-segmented">
                  <button
                    type="button"
                    aria-pressed={options.layout === "long"}
                    onClick={() => updateOptions({ layout: "long" })}
                  >
                    经典长图
                  </button>
                  <button
                    type="button"
                    aria-pressed={options.layout === "cards"}
                    onClick={() => updateOptions({ layout: "cards" })}
                  >
                    3:4 多图卡片
                  </button>
                </div>
                {options.layout === "cards" && (
                  <small className="diary-export-meta">
                    已自动分为 {pages.length} 张（每张 1080×1440px）
                  </small>
                )}
                {options.layout === "long" && longHeight > 0 && (
                  <small className="diary-export-meta">
                    预计尺寸 {longScaleInfo.outputWidth}×
                    {longScaleInfo.outputHeight}px
                  </small>
                )}
              </div>

              {options.layout === "long" && longScaleInfo.longWarning && (
                <div className="diary-export-tip">
                  <p>{longScaleInfo.longWarning}</p>
                  <button
                    type="button"
                    className="diary-export-tip-action"
                    onClick={() => updateOptions({ layout: "cards" })}
                  >
                    一键切换为 3:4 多图卡片
                  </button>
                </div>
              )}

              <div className="diary-export-group">
                <span className="diary-export-label">卡片配色</span>
                <div className="diary-export-themes">
                  {DIARY_CARD_THEMES.map((theme) => (
                    <button
                      key={theme.id}
                      type="button"
                      aria-pressed={options.theme === theme.id}
                      onClick={() => updateOptions({ theme: theme.id })}
                    >
                      <span
                        className="diary-export-swatch"
                        style={{
                          background: theme.cardBg,
                          borderColor: theme.swatch,
                        }}
                        aria-hidden="true"
                      />
                      {theme.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="diary-export-group">
                <span className="diary-export-label">字体风格</span>
                <div className="diary-export-segmented">
                  <button
                    type="button"
                    aria-pressed={options.font === "sans"}
                    onClick={() => updateOptions({ font: "sans" })}
                  >
                    无衬线
                  </button>
                  <button
                    type="button"
                    aria-pressed={options.font === "serif"}
                    onClick={() => updateOptions({ font: "serif" })}
                  >
                    衬线手账
                  </button>
                </div>
              </div>

              <div className="diary-export-group">
                <span className="diary-export-label">顶部日期</span>
                <div className="diary-export-segmented">
                  {(
                    [
                      ["date", "仅日期"],
                      ["datetime", "含时间"],
                      ["hidden", "隐藏"],
                    ] as const
                  ).map(([value, label]) => (
                    <button
                      key={value}
                      type="button"
                      aria-pressed={options.dateStyle === value}
                      onClick={() => updateOptions({ dateStyle: value })}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="diary-export-group">
                <span className="diary-export-label">展示信息</span>
                <div className="diary-export-checks">
                  {diary.tags.length > 0 && (
                    <label>
                      <input
                        type="checkbox"
                        checked={options.showTags}
                        onChange={(e) =>
                          updateOptions({ showTags: e.target.checked })
                        }
                      />
                      显示标签
                    </label>
                  )}
                  {diary.description.trim() && (
                    <label>
                      <input
                        type="checkbox"
                        checked={options.showDescription}
                        onChange={(e) =>
                          updateOptions({ showDescription: e.target.checked })
                        }
                      />
                      显示简介
                    </label>
                  )}
                  <label>
                    <input
                      type="checkbox"
                      checked={options.showFooter}
                      onChange={(e) =>
                        updateOptions({ showFooter: e.target.checked })
                      }
                    />
                    显示底部落款
                  </label>
                </div>
                {options.showFooter && (
                  <label className="diary-export-sig-field">
                    落款署名（自动附带日期）
                    <input
                      type="text"
                      maxLength={40}
                      value={options.signature}
                      placeholder="kio"
                      onChange={(e) =>
                        updateOptions({ signature: e.target.value })
                      }
                    />
                  </label>
                )}
              </div>

              <div className="diary-export-group">
                <span className="diary-export-label">导出格式</span>
                <div className="diary-export-segmented">
                  <button
                    type="button"
                    aria-pressed={options.format === "png"}
                    onClick={() => updateOptions({ format: "png" })}
                  >
                    PNG 高清
                  </button>
                  <button
                    type="button"
                    aria-pressed={options.format === "jpeg"}
                    onClick={() => updateOptions({ format: "jpeg" })}
                  >
                    JPG 轻量
                  </button>
                </div>
              </div>
            </div>

            <div className="diary-export-footer">
              {error && (
                <p role="alert" className="warning">
                  {error}
                </p>
              )}
              {status && (
                <p role="status" className="diary-notice">
                  {status}
                </p>
              )}

              <div className="diary-export-actions">
                <button
                  type="button"
                  className="primary"
                  disabled={exporting || loadingImages}
                  onClick={() => void generateImages("download")}
                >
                  {exporting
                    ? "生成中…"
                    : options.layout === "cards" && pages.length > 1
                      ? `下载全部（${pages.length} 张）`
                      : "下载图片"}
                </button>
                {options.layout === "long" && canCopyImage() && (
                  <button
                    type="button"
                    disabled={exporting || loadingImages}
                    onClick={() => void copyNodeImage(longCardRef.current)}
                  >
                    复制图片到剪贴板
                  </button>
                )}
                {canShareFiles() && (
                  <button
                    type="button"
                    disabled={exporting || loadingImages}
                    onClick={() => void generateImages("share")}
                  >
                    系统分享
                  </button>
                )}
                <button
                  type="button"
                  disabled={exporting || loadingImages}
                  onClick={() => void generateImages("preview")}
                >
                  生成长按保存图
                </button>
              </div>
            </div>
          </aside>
        </div>

        {/* Hidden measurement sandbox for accurate 3:4 auto-pagination */}
        {options.layout === "cards" && (
          <div
            aria-hidden="true"
            className="diary-export-measure"
            style={{ width: DIARY_CARD_WIDTH }}
          >
            <div className={`${cardThemeClass} diary-export-card--paged`}>
              <div className="diary-export-sheet">
                <div
                  ref={measureHeaderRef}
                  className="diary-export-measure-slot"
                >
                  {renderHeader()}
                </div>
                <div
                  ref={measureContHeaderRef}
                  className="diary-export-measure-slot"
                >
                  <div className="diary-export-cont-head">
                    <span>{titleText}</span>
                    {dateText && <small>{dateText}</small>}
                  </div>
                </div>
                <div
                  ref={measureFooterRef}
                  className="diary-export-measure-slot"
                >
                  {renderFooter(0, 2)}
                </div>
                <div
                  ref={measureBlocksRef}
                  className="diary-export-body"
                  onLoadCapture={() => setMeasureVersion((v) => v + 1)}
                >
                  {pagedBlocks.map((html, idx) => (
                    <div
                      key={idx}
                      className="diary-export-block"
                      dangerouslySetInnerHTML={{ __html: html }}
                    />
                  ))}
                </div>
              </div>
            </div>
          </div>
        )}
      </section>
    </div>
  );

  return createPortal(dialog, document.body);
}
