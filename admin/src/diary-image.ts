export type DiaryImageInput = {
  title: string;
  date: string;
  tags: string[];
  description: string;
  body: string;
};

export type DiaryCardTheme = "lavender" | "paper" | "night" | "minimal";
export type DiaryCardLayout = "long" | "cards";
export type DiaryCardFont = "sans" | "serif";
export type DiaryCardDateStyle = "date" | "datetime" | "hidden";
export type DiaryImageFormat = "png" | "jpeg";

export type DiaryImageOptions = {
  theme: DiaryCardTheme;
  layout: DiaryCardLayout;
  font: DiaryCardFont;
  dateStyle: DiaryCardDateStyle;
  showTags: boolean;
  showDescription: boolean;
  showFooter: boolean;
  signature: string;
  format: DiaryImageFormat;
};

export const DIARY_CARD_WIDTH = 360;
export const DIARY_CARD_PAGE_HEIGHT = 480;
export const DIARY_EXPORT_PREFERRED_SCALE = 3;
export const MAX_CANVAS_PIXELS = 15_500_000;
export const MAX_CANVAS_DIMENSION = 16_000;
export const WECHAT_LONG_HEIGHT_WARN_PX = 4500;

export const DIARY_CARD_THEMES: ReadonlyArray<{
  id: DiaryCardTheme;
  label: string;
  swatch: string;
  cardBg: string;
}> = [
  { id: "lavender", label: "淡紫", swatch: "#765b99", cardBg: "#f3eef9" },
  { id: "paper", label: "暖纸", swatch: "#8c5e3c", cardBg: "#f2ece1" },
  { id: "night", label: "夜幕", swatch: "#272133", cardBg: "#1b1724" },
  { id: "minimal", label: "纯白", swatch: "#4a5568", cardBg: "#f4f4f6" },
];

export function defaultDiaryImageOptions(dark = false): DiaryImageOptions {
  return {
    theme: dark ? "night" : "lavender",
    layout: "long",
    font: "sans",
    dateStyle: "date",
    showTags: true,
    showDescription: true,
    showFooter: true,
    signature: "kio",
    format: "png",
  };
}

export function formatDiaryDate(
  raw: string,
  style: DiaryCardDateStyle,
): string {
  if (style === "hidden") return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const match =
    /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::\d{2})?)?/.exec(
      trimmed,
    );
  if (!match) return trimmed;
  const [, year, month, day, hour, minute] = match;
  if (style === "date") return `${year} 年 ${month} 月 ${day} 日`;
  return hour && minute
    ? `${year}.${month}.${day} ${hour}:${minute}`
    : `${year}.${month}.${day}`;
}

export function formatFooterDate(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(trimmed);
  return match ? `${match[1]}.${match[2]}.${match[3]}` : trimmed.slice(0, 10);
}

export function formatFooterText(signature: string, date: string): string {
  return [signature.trim(), formatFooterDate(date)].filter(Boolean).join(" · ");
}

export function buildImageFileName(
  title: string,
  date: string,
  format: DiaryImageFormat,
  pageIndex?: number,
  totalPages?: number,
): string {
  const safeTitle =
    title
      .trim()
      .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
      .replace(/\s+/g, " ")
      .slice(0, 60) || "日记";
  const datePrefix = /^(\d{4}-\d{2}-\d{2})/.exec(date.trim())?.[1];
  const base = datePrefix ? `${datePrefix}_${safeTitle}` : safeTitle;
  const pageSuffix =
    totalPages && totalPages > 1 && pageIndex !== undefined
      ? `_${String(pageIndex + 1).padStart(2, "0")}`
      : "";
  const ext = format === "jpeg" ? ".jpg" : ".png";
  return base + pageSuffix + ext;
}

export function computeSafeExportScale(
  width: number,
  height: number,
  preferredScale = DIARY_EXPORT_PREFERRED_SCALE,
): {
  scale: number;
  outputWidth: number;
  outputHeight: number;
  clamped: boolean;
  longWarning: string | null;
} {
  const safeWidth = Math.max(1, width);
  const safeHeight = Math.max(1, height);
  let maxScale = preferredScale;
  if (safeWidth * maxScale * safeHeight * maxScale > MAX_CANVAS_PIXELS) {
    maxScale = Math.min(
      maxScale,
      Math.sqrt(MAX_CANVAS_PIXELS / (safeWidth * safeHeight)),
    );
  }
  const maxDim = Math.max(safeWidth, safeHeight);
  if (maxDim * maxScale > MAX_CANVAS_DIMENSION) {
    maxScale = Math.min(maxScale, MAX_CANVAS_DIMENSION / maxDim);
  }
  let scale = preferredScale;
  let clamped = false;
  if (maxScale < preferredScale) {
    scale = Math.max(1, Math.floor(maxScale * 100) / 100);
    clamped = true;
  }
  const outputWidth = Math.round(safeWidth * scale);
  const outputHeight = Math.round(safeHeight * scale);
  const longWarning =
    outputHeight > WECHAT_LONG_HEIGHT_WARN_PX
      ? `当前长图高约 ${outputHeight}px，微信朋友圈可能会压缩画质${clamped ? "，且已自动降低导出倍率以防浏览器画布超限" : ""}，建议切换为「3:4 多图卡片」或 JPG 格式。`
      : null;
  return { scale, outputWidth, outputHeight, clamped, longWarning };
}

export function paginateBlocks(
  heights: number[],
  firstPageCapacity: number,
  nextPageCapacity: number,
  gap = 0,
): number[][] {
  if (heights.length === 0) return [[]];
  const pages: number[][] = [];
  let current: number[] = [];
  let used = 0;

  for (let i = 0; i < heights.length; i++) {
    const height = Math.max(0, heights[i]);
    const capacity = pages.length === 0 ? firstPageCapacity : nextPageCapacity;
    const addition = current.length === 0 ? height : gap + height;
    if (current.length > 0 && used + addition > capacity) {
      pages.push(current);
      current = [i];
      used = height;
    } else {
      current.push(i);
      used += addition;
    }
  }
  if (current.length > 0) pages.push(current);
  return pages;
}

function splitTextIntoSpans(
  text: string,
  pattern: RegExp,
): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  let start = 0;
  pattern.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    const end = match.index + match[0].length;
    if (end > start) spans.push([start, end]);
    start = end;
  }
  if (start < text.length) spans.push([start, text.length]);
  return spans;
}

function trimRange(text: string, start: number, end: number): [number, number] | null {
  let s = start;
  let e = end;
  while (s < e && /\s/.test(text[s])) s++;
  while (e > s && /\s/.test(text[e - 1])) e--;
  return s < e ? [s, e] : null;
}

export function computeTextSplitRanges(
  text: string,
  maxChars = 120,
): Array<[number, number]> {
  const whole = trimRange(text, 0, text.length);
  if (!whole) return [];
  if (whole[1] - whole[0] <= maxChars) return [whole];

  const primarySpans = splitTextIntoSpans(text, /[。！？!?；;\n]+/g);
  const ranges: Array<[number, number]> = [];
  let bufStart = -1;
  let bufEnd = -1;

  const flush = () => {
    if (bufStart >= 0 && bufEnd > bufStart) {
      const trimmed = trimRange(text, bufStart, bufEnd);
      if (trimmed) ranges.push(trimmed);
    }
    bufStart = -1;
    bufEnd = -1;
  };

  const pushFixed = (start: number, end: number) => {
    let cursor = start;
    while (cursor < end) {
      let next = Math.min(end, cursor + maxChars);
      if (next < end && /[A-Za-z0-9]/.test(text[next - 1]) && /[A-Za-z0-9]/.test(text[next])) {
        const space = text.lastIndexOf(" ", next);
        if (space > cursor + Math.floor(maxChars * 0.5)) next = space + 1;
      }
      const trimmed = trimRange(text, cursor, next);
      if (trimmed) ranges.push(trimmed);
      cursor = next;
    }
  };

  const pushOversizedSpan = (start: number, end: number) => {
    const slice = text.slice(start, end);
    const clauseSpans = splitTextIntoSpans(slice, /[，,、：:]+/g);
    let cStart = -1;
    let cEnd = -1;
    const flushClause = () => {
      if (cStart >= 0 && cEnd > cStart) {
        const trimmed = trimRange(text, cStart, cEnd);
        if (trimmed) ranges.push(trimmed);
      }
      cStart = -1;
      cEnd = -1;
    };
    for (const [relS, relE] of clauseSpans) {
      const s = start + relS;
      const e = start + relE;
      if (e - s > maxChars) {
        flushClause();
        pushFixed(s, e);
        continue;
      }
      if (cStart >= 0 && e - cStart > maxChars) {
        flushClause();
        cStart = s;
        cEnd = e;
      } else {
        if (cStart < 0) cStart = s;
        cEnd = e;
      }
    }
    flushClause();
  };

  for (const [s, e] of primarySpans) {
    if (e - s > maxChars) {
      flush();
      pushOversizedSpan(s, e);
      continue;
    }
    if (bufStart >= 0 && e - bufStart > maxChars) {
      flush();
      bufStart = s;
      bufEnd = e;
    } else {
      if (bufStart < 0) bufStart = s;
      bufEnd = e;
    }
  }
  flush();
  return ranges;
}

export function splitLongParagraphText(
  text: string,
  maxChars = 150,
): string[] {
  return computeTextSplitRanges(text, maxChars).map(([start, end]) =>
    text.slice(start, end),
  );
}
