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
  let scale = preferredScale;
  let clamped = false;
  if (safeWidth * scale * safeHeight * scale > MAX_CANVAS_PIXELS) {
    scale = Math.max(
      1,
      Math.floor(Math.sqrt(MAX_CANVAS_PIXELS / (safeWidth * safeHeight)) * 100) /
        100,
    );
    clamped = true;
  }
  const outputWidth = Math.round(safeWidth * scale);
  const outputHeight = Math.round(safeHeight * scale);
  const longWarning =
    outputHeight > WECHAT_LONG_HEIGHT_WARN_PX
      ? `当前长图高约 ${outputHeight}px，微信朋友圈可能会压缩画质，建议切换为「3:4 分页卡片」或 JPEG 格式。`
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

export function splitLongParagraphText(
  text: string,
  maxChars = 150,
): string[] {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) return trimmed ? [trimmed] : [];
  const sentences = trimmed
    .split(/(?<=[。！？!?；;\n])/)
    .map((part) => part.trim())
    .filter(Boolean);
  const chunks: string[] = [];
  let buffer = "";

  const pushOversized = (segment: string) => {
    for (let start = 0; start < segment.length; start += maxChars) {
      chunks.push(segment.slice(start, start + maxChars));
    }
  };

  for (const sentence of sentences) {
    if (sentence.length > maxChars) {
      if (buffer) {
        chunks.push(buffer);
        buffer = "";
      }
      pushOversized(sentence);
      continue;
    }
    if (buffer && buffer.length + sentence.length > maxChars) {
      chunks.push(buffer);
      buffer = sentence;
    } else {
      buffer += sentence;
    }
  }
  if (buffer) chunks.push(buffer);
  return chunks;
}
