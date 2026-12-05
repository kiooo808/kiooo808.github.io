import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  buildImageFileName,
  computeSafeExportScale,
  computeTextSplitRanges,
  defaultDiaryImageOptions,
  DIARY_CARD_PAGE_HEIGHT,
  DIARY_CARD_WIDTH,
  formatDiaryDate,
  formatFooterDate,
  formatFooterText,
  MAX_CANVAS_DIMENSION,
  MAX_CANVAS_PIXELS,
  paginateBlocks,
  splitLongParagraphText,
} from "../src/diary-image";

test("default options use kio signature and match light/dark theme", () => {
  const light = defaultDiaryImageOptions(false);
  assert.equal(light.signature, "kio");
  assert.equal(light.theme, "lavender");
  assert.equal(light.layout, "long");
  assert.equal(light.showFooter, true);

  const dark = defaultDiaryImageOptions(true);
  assert.equal(dark.theme, "night");
  assert.equal(dark.signature, "kio");
});

test("date and footer formatting support date, datetime, hidden, and kio signature", () => {
  assert.equal(formatDiaryDate("2026-12-05 18:30:45", "date"), "2026 年 12 月 05 日");
  assert.equal(formatDiaryDate("2026-12-05 18:30:45", "datetime"), "2026.12.05 18:30");
  assert.equal(formatDiaryDate("2026-12-05", "datetime"), "2026.12.05");
  assert.equal(formatDiaryDate("2026-12-05 18:30:45", "hidden"), "");
  assert.equal(formatFooterDate("2026-12-05 18:30:45"), "2026.12.05");
  assert.equal(formatFooterText("kio", "2026-12-05 18:30:45"), "kio · 2026.12.05");
  assert.equal(formatFooterText("  ", "2026-12-05"), "2026.12.05");
  assert.equal(formatFooterText("kio", ""), "kio");
});

test("buildImageFileName sanitizes characters and appends page index for multi-card exports", () => {
  assert.equal(
    buildImageFileName("雨天/散步:记录", "2026-12-05 10:00:00", "png"),
    "2026-12-05_雨天_散步_记录.png",
  );
  assert.equal(
    buildImageFileName("冬日随笔", "2026-12-05", "jpeg", 0, 3),
    "2026-12-05_冬日随笔_01.jpg",
  );
  assert.equal(
    buildImageFileName("冬日随笔", "2026-12-05", "png", 2, 3),
    "2026-12-05_冬日随笔_03.png",
  );
  assert.equal(buildImageFileName("   ", "", "png"), "日记.png");
});

test("computeSafeExportScale yields 1080x1440 for 3:4 cards and clamps ultra-long canvases", () => {
  const card = computeSafeExportScale(DIARY_CARD_WIDTH, DIARY_CARD_PAGE_HEIGHT);
  assert.equal(card.scale, 3);
  assert.equal(card.outputWidth, 1080);
  assert.equal(card.outputHeight, 1440);
  assert.equal(card.clamped, false);
  assert.equal(card.longWarning, null);

  const longCard = computeSafeExportScale(DIARY_CARD_WIDTH, 1800);
  assert.equal(longCard.outputHeight, 5400);
  assert.equal(longCard.clamped, false);
  assert.ok(longCard.longWarning?.includes("3:4 多图卡片"));

  const huge = computeSafeExportScale(DIARY_CARD_WIDTH, 8000);
  assert.equal(huge.clamped, true);
  assert.ok(huge.outputWidth * huge.outputHeight <= MAX_CANVAS_PIXELS + 5000);
  assert.ok(huge.outputHeight <= MAX_CANVAS_DIMENSION);
});

test("paginateBlocks distributes blocks cleanly across page capacities", () => {
  assert.deepEqual(paginateBlocks([], 200, 300, 10), [[]]);
  assert.deepEqual(
    paginateBlocks([80, 90, 100, 120, 120], 200, 260, 10),
    [
      [0, 1],
      [2, 3],
      [4],
    ],
  );
  // An oversized single block still occupies its own page without looping or dropping.
  assert.deepEqual(paginateBlocks([450, 50], 200, 260, 10), [[0], [1]]);
});

test("splitLongParagraphText and computeTextSplitRanges split long text cleanly on sentence and clause boundaries", () => {
  const short = "今天天气很好。";
  assert.deepEqual(splitLongParagraphText(short, 140), [short]);

  const long =
    "第一句话写今天的清晨阳光很柔和，走在路上感觉特别舒服。" +
    "第二句话记录中午和朋友吃了一顿很满意的午饭，聊了很多近况。" +
    "第三句话写下午回到书桌前整理了最近的想法和计划，顺便把日记补完。" +
    "第四句话希望明天也能保持这样的节奏和好心情！";
  const parts = splitLongParagraphText(long, 45);
  assert.ok(parts.length >= 3);
  assert.equal(parts.join(""), long);
  for (const part of parts) {
    assert.ok(part.length <= 45);
  }

  const clauseLong =
    "前半段写了很多没有句号的内容，但中间用逗号隔开，希望能优先在逗号处换行拆分，避免把词语从中间截断";
  const clauseRanges = computeTextSplitRanges(clauseLong, 26);
  assert.ok(clauseRanges.length >= 2);
  assert.equal(
    clauseRanges.map(([s, e]) => clauseLong.slice(s, e)).join(""),
    clauseLong,
  );
  assert.ok(clauseLong.slice(clauseRanges[0][0], clauseRanges[0][1]).endsWith("，"));

  const continuous = "字".repeat(120);
  const sliced = splitLongParagraphText(continuous, 50);
  assert.deepEqual(
    sliced.map((item) => item.length),
    [50, 50, 20],
  );
  assert.equal(sliced.join(""), continuous);
});

test("DiaryReader restricts image export UI to owner mode only", () => {
  const readerSource = readFileSync("src/DiaryReader.tsx", "utf8");
  assert.match(readerSource, /listing\.owner\s*&&[\s\S]*导出图片/);
  assert.match(readerSource, /listing\.owner\s*&&\s*exportingImage\s*&&/);
});
