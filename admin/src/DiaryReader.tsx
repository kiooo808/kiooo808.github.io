import { FormEvent, lazy, Suspense, useEffect, useRef, useState } from "react";
import type { DiarySummary } from "../shared/diary";
import { api, ApiError, send } from "./api";
import { DiaryMarkdown } from "./DiaryMarkdown";

const DiaryImageExport = lazy(() =>
  import("./DiaryImageExport").then((module) => ({
    default: module.DiaryImageExport,
  })),
);

type Listing = { owner: boolean; label: string; diaries: DiarySummary[] };
type Entry = DiarySummary & { body: string };

export function takeInviteFromAddress() {
  const url = new URL(window.location.href);
  const token = url.searchParams.get("k");
  if (token !== null) {
    url.searchParams.delete("k");
    history.replaceState(
      history.state,
      "",
      url.pathname + url.search + url.hash,
    );
  }
  return token;
}

export function DiaryReader({ initialToken }: { initialToken: string | null }) {
  const [listing, setListing] = useState<Listing>();
  const [entry, setEntry] = useState<Entry>();
  const [exportingImage, setExportingImage] = useState(false);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [dark, setDark] = useState(
    () =>
      localStorage.getItem("studio-theme") === "dark" ||
      (localStorage.getItem("studio-theme") === null &&
        window.matchMedia("(prefers-color-scheme: dark)").matches),
  );
  const entryHeading = useRef<HTMLHeadingElement>(null);
  const listHeading = useRef<HTMLHeadingElement>(null);
  const initial = useRef(initialToken);

  useEffect(() => {
    document.documentElement.dataset.theme = dark ? "dark" : "light";
  }, [dark]);
  useEffect(() => {
    document.title = "私密日记 · MyBlog";
    let live = true;
    const token = initial.current;
    void (async () => {
      try {
        if (token !== null) await send("/diary-share/unlock", { token });
        const data = await api<Listing>("/diary-share/list");
        if (live) setListing(data);
      } catch (e) {
        if (
          live &&
          !(token === null && e instanceof ApiError && e.status === 401)
        )
          setError((e as Error).message);
      } finally {
        if (live) setBusy(false);
      }
    })();
    const hide = (event: PageTransitionEvent) => {
      if (event.persisted) {
        // A restored page must re-check its cookie, scope and expiry.
        window.location.reload();
      }
    };
    window.addEventListener("pageshow", hide);
    return () => {
      live = false;
      window.removeEventListener("pageshow", hide);
    };
  }, []);

  async function run(operation: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await operation();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function unlock(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const token = code.trim();
    setCode("");
    void run(async () => {
      await send("/diary-share/unlock", { token });
      setListing(await api<Listing>("/diary-share/list"));
    });
  }
  function open(id: string) {
    void run(async () => {
      setExportingImage(false);
      setEntry(await api<Entry>("/diary-share/entry/" + id));
    });
  }
  useEffect(() => {
    if (entry) entryHeading.current?.focus();
    else if (listing) listHeading.current?.focus();
  }, [entry, listing]);
  const months = new Map<string, DiarySummary[]>();
  for (const item of listing?.diaries || []) {
    const month = item.date.slice(0, 7);
    if (!months.has(month)) months.set(month, []);
    months.get(month)!.push(item);
  }

  return (
    <main className="diary-reader">
      <header className="diary-reader-header">
        <a href="/diary" className="studio-brand">
          kiooo808 <span>私密日记</span>
        </a>
        <button type="button" onClick={() => setDark(!dark)}>
          {dark ? "亮色界面" : "暗色界面"}
        </button>
      </header>
      {error && (
        <p role="alert" className="warning">
          {error}
        </p>
      )}
      {busy && !listing ? (
        <p role="status">正在验证阅读权限…</p>
      ) : !listing ? (
        <section className="diary-card diary-unlock">
          <h1>私密日记</h1>
          <form onSubmit={unlock}>
            <label>
              邀请码
              <input
                type="password"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                required
                maxLength={64}
              />
            </label>
            <button type="submit" className="primary" disabled={busy}>
              进入阅读
            </button>
          </form>
        </section>
      ) : (
        <>
          <div className="diary-toolbar">
            <span>
              {listing.owner ? "主人阅读模式" : "访客 · " + listing.label}
            </span>
            {listing.owner ? (
              <a href="/">返回工作台 ↗</a>
            ) : (
              <button
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await send("/diary-share/logout", {});
                    setListing(undefined);
                    setEntry(undefined);
                    setExportingImage(false);
                  })
                }
              >
                退出阅读
              </button>
            )}
          </div>
          {entry ? (
            <article className="diary-card diary-entry">
              <div className="diary-toolbar diary-entry-actions">
                <button
                  type="button"
                  onClick={() => {
                    setEntry(undefined);
                    setExportingImage(false);
                    setError("");
                  }}
                >
                  ← 返回目录
                </button>
                {listing.owner && (
                  <button
                    type="button"
                    onClick={() => setExportingImage(true)}
                  >
                    导出图片
                  </button>
                )}
              </div>
              <h1 ref={entryHeading} tabIndex={-1}>
                {entry.title}
              </h1>
              <p className="diary-muted">
                {[entry.date, ...entry.tags].join(" · ")}
              </p>
              <DiaryMarkdown body={entry.body} />
              {listing.owner && exportingImage && (
                <Suspense fallback={null}>
                  <DiaryImageExport
                    diary={entry}
                    onClose={() => setExportingImage(false)}
                  />
                </Suspense>
              )}
            </article>
          ) : (
            <section className="diary-card">
              <h1 ref={listHeading} tabIndex={-1}>
                日记目录
              </h1>
              {months.size === 0 && <p>暂无可阅读的日记。</p>}
              {Array.from(months, ([month, diaries]) => (
                <section key={month} className="diary-month">
                  <h2>
                    {/^\d{4}-\d{2}$/.test(month)
                      ? month.replace("-", " 年 ") + " 月"
                      : month || "未标注日期"}
                  </h2>
                  <ul className="diary-list">
                    {diaries.map((item) => (
                      <li key={item.id}>
                        <button
                          disabled={busy}
                          type="button"
                          onClick={() => open(item.id)}
                        >
                          <strong>{item.title}</strong>
                          <small>{item.date}</small>
                        </button>
                        {item.description && <p>{item.description}</p>}
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
              {busy && <p role="status">正在打开日记…</p>}
            </section>
          )}
        </>
      )}
    </main>
  );
}
