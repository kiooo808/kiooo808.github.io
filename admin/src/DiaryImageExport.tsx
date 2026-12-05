import {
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

const BLOCK_GAP = 10;
const CARD_INNER_USABLE_HEIGHT = 398;
const CARD_PAGE_BUFFER = 14;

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

function buildHtmlBlocks(
  body: string,
  imageDataUrls: Record<string, string>,
  splitParagraphs: boolean,
): string[] {
  const fragment = sanitizeDiaryFragment(body, {
    exportMode: true,
    imageDataUrls,
  });
  const blocks: string[] = [];
  for (const node of Array.from(fragment.childNodes)) {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = node.textContent?.trim();
      if (!text) continue;
      const parts = splitParagraphs ? splitLongParagraphText(text) : [text];
      for (const part of parts) {
        const p = document.createElement("p");
        p.textContent = part;
        blocks.push(p.outerHTML);
      }
      continue;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) continue;
    const element = node as HTMLElement;
    if (
      splitParagraphs &&
      element.tagName === "P" &&
      element.childElementCount === 0 &&
      (element.textContent || "").trim().length > 140
    ) {
      for (const part of splitLongParagraphText(element.textContent || "", 140)) {
        const p = document.createElement("p");
        p.textContent = part;
        blocks.push(p.outerHTML);
      }
      continue;
    }
    blocks.push(element.outerHTML);
  }
  return blocks;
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
  const [pages, setPages] = useState<number[][]>([[]]);
  const [longHeight, setLongHeight] = useState(0);
  const [exporting, setExporting] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [generated, setGenerated] = useState<GeneratedImage[]>([]);

  const longCardRef = useRef<HTMLDivElement>(null);
  const pagedCardRefs = useRef<(HTMLDivElement | null)[]>([]);
  const measureHeaderRef = useRef<HTMLDivElement>(null);
  const measureContHeaderRef = useRef<HTMLDivElement>(null);
  const measureFooterRef = useRef<HTMLDivElement>(null);
  const measureBlocksRef = useRef<HTMLDivElement>(null);
  const generatedRef = useRef<GeneratedImage[]>([]);
  generatedRef.current = generated;

  const revokeGenerated = useCallback((items: GeneratedImage[]) => {
    for (const item of items) URL.revokeObjectURL(item.url);
  }, []);

  useEffect(() => {
    const background =
      document.querySelector<HTMLElement>(".studio") ||
      document.querySelector<HTMLElement>(".diary-reader");
    if (background) background.inert = true;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      if (background) background.inert = false;
      document.removeEventListener("keydown", onKeyDown);
      revokeGenerated(generatedRef.current);
    };
  }, [onClose, revokeGenerated]);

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

  // Measure long card height for WeChat compression tips.
  useLayoutEffect(() => {
    if (options.layout !== "long") return;
    const node = longCardRef.current;
    if (!node) return;
    const update = () => setLongHeight(node.offsetHeight);
    update();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => observer.disconnect();
  }, [options, longHtml, measureVersion]);

  // Measure block heights for 3:4 auto-pagination.
  useLayoutEffect(() => {
    if (options.layout !== "cards") return;
    const headerHeight = measureHeaderRef.current?.offsetHeight || 0;
    const contHeaderHeight = measureContHeaderRef.current?.offsetHeight || 0;
    const footerHeight = measureFooterRef.current?.offsetHeight || 0;
    const container = measureBlocksRef.current;
    if (!container) {
      setPages([[]]);
      return;
    }
    const heights = Array.from(container.children).map(
      (child) => (child as HTMLElement).offsetHeight,
    );
    const firstCapacity = Math.max(
      96,
      CARD_INNER_USABLE_HEIGHT - headerHeight - footerHeight - CARD_PAGE_BUFFER,
    );
    const nextCapacity = Math.max(
      140,
      CARD_INNER_USABLE_HEIGHT -
        contHeaderHeight -
        footerHeight -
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
    if (!container || !container.querySelector("img")) return;
    let active = true;
    void waitForCardImages(container).then(() => {
      if (active) setMeasureVersion((v) => v + 1);
    });
    return () => {
      active = false;
    };
  }, [options.layout, pagedBlocks]);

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
            ? `已生成并下载全部 ${results.length} 张 3:4 卡片（下方也可长按单张保存）。`
            : `已下载图片（${results[0].width}×${results[0].height}px），手机端也可在下方长按保存。`,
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
          setStatus("当前浏览器不支持直接分享文件，已生成图片供下方保存。");
        }
      } else {
        setStatus(
          results.length > 1
            ? `已生成 ${results.length} 张图片，可在下方长按保存到相册。`
            : `已生成图片（${results[0].width}×${results[0].height}px），可在下方长按保存。`,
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
          <div className="diary-export-stage" aria-label="图片预览区">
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
            {options.layout === "long" ? (
              <div className="diary-export-preview-single">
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
              </div>
            ) : (
              <div className="diary-export-preview-grid">
                {pages.map((blockIndices, pageIndex) => (
                  <div
                    key={pageIndex}
                    className="diary-export-page-slot"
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
                  </div>
                ))}
              </div>
            )}

            {generated.length > 0 && (
              <section
                className="diary-export-output"
                aria-label="已生成的图片"
              >
                <h3>已生成图片（手机端可直接长按保存）</h3>
                <div className="diary-export-output-list">
                  {generated.map((item) => (
                    <figure key={item.index} className="diary-export-output-item">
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
          </div>

          <aside className="diary-export-sidebar" aria-label="样式与导出设置">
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
              <p className="diary-export-tip">{longScaleInfo.longWarning}</p>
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
                <div ref={measureHeaderRef}>{renderHeader()}</div>
                <div ref={measureContHeaderRef}>
                  <div className="diary-export-cont-head">
                    <span>{titleText}</span>
                    {dateText && <small>{dateText}</small>}
                  </div>
                </div>
                <div ref={measureFooterRef}>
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
