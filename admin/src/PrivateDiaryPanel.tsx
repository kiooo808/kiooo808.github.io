import { FormEvent, lazy, Suspense, useEffect, useState } from "react";
import { stringify } from "yaml";
import { DEFAULT_DIARY_VISIBILITY } from "../shared/diary";
import type {
  Diary,
  DiaryFields,
  DiaryInvite,
  DiaryMedia,
  DiaryView,
} from "../shared/diary";
import { api, send } from "./api";
import { DiaryMarkdown } from "./DiaryMarkdown";
import type { DiaryImageInput } from "./diary-image";

const DiaryImageExport = lazy(() =>
  import("./DiaryImageExport").then((module) => ({
    default: module.DiaryImageExport,
  })),
);

type ListItem = Omit<Diary, "body">;
type CreatedInvite = { token: string; share_url: string };
const statusLabel = {
  active: "可用",
  revoked: "已吊销",
  expired: "已过期",
  exhausted: "次数已用完",
};
const actionLabel = { list: "打开目录", read: "阅读", denied: "拒绝访问" };
const tabs = [
  ["entries", "私密日记"],
  ["invites", "专属邀请"],
  ["views", "访问记录"],
] as const;
const displayTime = (value: string | null) =>
  value
    ? new Date(value).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" })
    : "—";
const itemUrl = (id: string) => "/private-diaries/" + id;

function defaultDiary(): DiaryFields {
  return {
    title: "",
    body: "",
    description: "",
    tags: [],
    visibility: DEFAULT_DIARY_VISIBILITY,
    date: new Date().toLocaleString("sv-SE", { timeZone: "Asia/Shanghai" }),
  };
}

function backup(entry: DiaryFields) {
  const { title, date, tags, description, visibility, body } = entry;
  const text =
    "---\n" +
    stringify({ title, date, tags, description, visibility }) +
    "---\n\n" +
    body;
  const url = URL.createObjectURL(
    new Blob([text], { type: "text/markdown;charset=utf-8" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download =
    (title.trim().replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_") || "日记") + ".md";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function PrivateDiaryPanel({
  onDirty,
}: {
  onDirty: (dirty: boolean) => void;
}) {
  const [tab, setTab] = useState<(typeof tabs)[number][0]>("entries");
  const [items, setItems] = useState<ListItem[]>([]);
  const [invites, setInvites] = useState<DiaryInvite[]>([]);
  const [archived, setArchived] = useState(false);
  const [entry, setEntry] = useState<Diary>();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<DiaryFields>();
  const [tagsText, setTagsText] = useState("");
  const [query, setQuery] = useState("");
  const [visibility, setVisibility] = useState("all");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [created, setCreated] = useState<CreatedInvite>();
  const [editingInviteId, setEditingInviteId] = useState<string>();
  const [exportingImage, setExportingImage] = useState<DiaryImageInput>();
  const dirty = !!(
    editing &&
    draft &&
    ((["title", "body", "date", "description", "visibility"] as const).some(
      (key) => draft[key] !== entry?.[key],
    ) ||
      tagsText !== (entry?.tags.join("、") ?? ""))
  );

  useEffect(() => {
    onDirty(dirty);
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => {
      window.removeEventListener("beforeunload", warn);
      onDirty(false);
    };
  }, [dirty, onDirty]);

  async function run(work: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await work();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const loadEntries = async (inTrash: boolean) => {
    setItems(
      await api<ListItem[]>(
        "/private-diaries" + (inTrash ? "?archived=1" : ""),
      ),
    );
  };
  const loadInvites = async () =>
    setInvites(await api<DiaryInvite[]>("/diary-invites"));

  useEffect(() => {
    void run(() => loadEntries(false));
  }, []);
  function start(value?: Diary) {
    setEntry(value);
    setDraft(value || defaultDiary());
    setTagsText(value?.tags.join("、") || "");
    setEditing(true);
  }
  function canDiscard() {
    return !dirty || window.confirm("放弃这篇日记的未保存修改？");
  }
  function switchTab(next: (typeof tabs)[number][0]) {
    if (next === tab || !canDiscard()) return;
    setEditing(false);
    setTab(next);
    setCreated(undefined);
    setEditingInviteId(undefined);
    void run(async () => {
      if (next === "entries") await loadEntries(archived);
      if (next === "invites") await loadEntries(false);
      if (next !== "entries") await loadInvites();
    });
  }
  function patch(value: Partial<DiaryFields>) {
    setDraft((current) => (current ? { ...current, ...value } : current));
  }
  const valueToSave = () => ({
    ...draft!,
    tags: tagsText
      .split(/[,，、]/)
      .map((tag) => tag.trim())
      .filter(Boolean),
  });
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void run(async () => {
      const saved = (await send(
        entry ? itemUrl(entry.id) : "/private-diaries",
        valueToSave(),
        entry ? "PUT" : "POST",
      )) as Diary;
      start(saved);
      await loadEntries(false);
      setNotice("日记已保存。");
    });
  }
  function upload(file: File) {
    if (!entry) return;
    void run(async () => {
      const media = await api<DiaryMedia>(itemUrl(entry.id) + "/media", {
        method: "POST",
        body: file,
        headers: {
          "Content-Type": file.type || "application/octet-stream",
          "X-File-Name": encodeURIComponent(file.name),
        },
      });
      const name = media.name.replace(/[\\[\]]/g, "\\$&");
      patch({
        body:
          (draft!.body ? draft!.body.trimEnd() + "\n\n" : "") +
          (media.type.startsWith("image/") ? "!" : "") +
          "[" +
          name +
          "](" +
          media.url +
          ")\n",
      });
      setNotice("已插入附件，保存日记后即可保留正文中的链接。");
    });
  }
  function manage(id: string, action: "archive" | "restore" | "purge") {
    if (action === "purge" && !window.confirm("永久删除这篇日记及其私密附件？"))
      return;
    void run(async () => {
      if (action === "restore") await send(itemUrl(id) + "/restore", {});
      else
        await api(itemUrl(id) + (action === "purge" ? "?permanent=1" : ""), {
          method: "DELETE",
        });
      if (entry?.id === id) setEditing(false);
      await loadEntries(archived);
    });
  }

  const filtered = items.filter(
    (item) =>
      (visibility === "all" || item.visibility === visibility) &&
      [item.title, item.description, item.date, ...item.tags]
        .join(" ")
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  );

  return (
    <section className="diary-panel" aria-label="私密日记管理">
      <nav className="diary-toolbar" aria-label="日记导航">
        {tabs.map(([key, label]) => (
          <button
            key={key}
            type="button"
            disabled={busy}
            aria-pressed={tab === key}
            onClick={() => switchTab(key)}
          >
            {label}
          </button>
        ))}
        <a href="/diary" target="_blank" rel="noreferrer" className="button">
          打开阅读页 ↗
        </a>
      </nav>
      {error && (
        <p role="alert" className="warning">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="diary-notice">
          {notice}
        </p>
      )}
      {tab === "entries" && (
        <>
          <div className="diary-toolbar diary-card">
            <label>
              搜索
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="标题、简介、标签或日期"
              />
            </label>
            <label>
              可见性
              <select
                value={visibility}
                onChange={(e) => setVisibility(e.target.value)}
              >
                <option value="all">全部</option>
                <option value="owner">仅自己可见</option>
                <option value="invite">受邀可见</option>
              </select>
            </label>
            <button
              disabled={busy}
              type="button"
              aria-pressed={archived}
              onClick={() => {
                if (!canDiscard()) return;
                setEditing(false);
                void run(async () => {
                  await loadEntries(!archived);
                  setArchived(!archived);
                });
              }}
            >
              {archived ? "返回日记" : "回收站"}
            </button>
            {!archived && (
              <button
                type="button"
                className="primary"
                disabled={busy}
                onClick={() => {
                  if (canDiscard()) start();
                }}
              >
                新建日记
              </button>
            )}
          </div>
          {editing && draft && (
            <form className="diary-card diary-form" onSubmit={save}>
              <div className="diary-toolbar">
                <h2>{entry ? "编辑日记" : "新建日记"}</h2>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    if (canDiscard()) setEditing(false);
                  }}
                >
                  关闭编辑
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => backup(valueToSave())}
                >
                  导出 Markdown
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setExportingImage(valueToSave())}
                >
                  导出图片
                </button>
                <button type="submit" className="primary" disabled={busy}>
                  保存日记
                </button>
              </div>
              <fieldset disabled={busy} className="diary-form-fields">
                <label>
                  标题
                  <input
                    required
                    maxLength={200}
                    value={draft.title}
                    onChange={(e) => patch({ title: e.target.value })}
                  />
                </label>
                <label>
                  日期
                  <input
                    type="datetime-local"
                    required
                    step="1"
                    value={
                      draft.date.length === 10
                        ? draft.date + "T00:00"
                        : draft.date.replace(" ", "T")
                    }
                    onChange={(e) =>
                      patch({ date: e.target.value.replace("T", " ") })
                    }
                  />
                </label>
                <label>
                  标签
                  <input
                    value={tagsText}
                    onChange={(e) => setTagsText(e.target.value)}
                    placeholder="用逗号或顿号分隔"
                  />
                </label>
                <label>
                  可见性
                  <select
                    value={draft.visibility}
                    onChange={(e) =>
                      patch({
                        visibility: e.target.value as DiaryFields["visibility"],
                      })
                    }
                  >
                    <option value="owner">仅自己可见</option>
                    <option value="invite">受邀可见</option>
                  </select>
                </label>
                <label className="diary-full">
                  简介
                  <input
                    maxLength={2000}
                    value={draft.description}
                    onChange={(e) => patch({ description: e.target.value })}
                  />
                </label>
                <div className="diary-full diary-editor">
                  <label>
                    正文（Markdown）
                    <textarea
                      rows={16}
                      value={draft.body}
                      onChange={(e) => patch({ body: e.target.value })}
                    />
                  </label>
                  <section aria-label="实时预览">
                    <h3>实时预览</h3>
                    <DiaryMarkdown body={draft.body} />
                  </section>
                </div>
                <label className="diary-full">
                  私密图片或 PDF（最多 10 MB）
                  <input
                    type="file"
                    disabled={!entry || busy}
                    accept="image/jpeg,image/png,image/webp,image/gif,application/pdf"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      e.target.value = "";
                      if (file) upload(file);
                    }}
                  />
                  {!entry && <small>保存日记后即可上传附件。</small>}
                </label>
              </fieldset>
            </form>
          )}
          <section className="diary-card">
            <h2>{archived ? "日记回收站" : "日记列表"}</h2>
            {!filtered.length && (
              <p>{busy ? "正在读取日记…" : "没有符合条件的日记。"}</p>
            )}
            <ul className="diary-list">
              {filtered.map((item) => (
                <li key={item.id} className="diary-toolbar">
                  <div className="diary-item">
                    <strong>{item.title}</strong>{" "}
                    <small>
                      {item.date} ·{" "}
                      {item.visibility === "owner" ? "仅自己" : "受邀可见"}
                    </small>
                    {item.description && <p>{item.description}</p>}
                  </div>
                  {archived ? (
                    <>
                      <button
                        disabled={busy}
                        onClick={() => manage(item.id, "restore")}
                      >
                        恢复
                      </button>
                      <button
                        disabled={busy}
                        onClick={() => manage(item.id, "purge")}
                      >
                        永久删除
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        disabled={busy}
                        onClick={() => {
                          if (canDiscard())
                            void run(async () =>
                              start(await api<Diary>(itemUrl(item.id))),
                            );
                        }}
                      >
                        编辑
                      </button>
                      <button
                        disabled={busy}
                        onClick={() => {
                          if (canDiscard()) manage(item.id, "archive");
                        }}
                      >
                        移入回收站
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void run(async () =>
                        backup(await api<Diary>(itemUrl(item.id))),
                      )
                    }
                  >
                    导出 MD
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void run(async () =>
                        setExportingImage(await api<Diary>(itemUrl(item.id))),
                      )
                    }
                  >
                    导出图片
                  </button>
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
      {tab === "invites" && (
        <section className="diary-card">
          <h2>生成专属邀请</h2>
          <InviteForm
            entries={items.filter(
              (item) => item.visibility === "invite" && !item.archived,
            )}
            busy={busy}
            create={(values) =>
              run(async () => {
                setCreated(undefined);
                setCreated(
                  (await send("/diary-invites", values)) as CreatedInvite,
                );
                await loadInvites();
              })
            }
          />
          {created && (
            <div className="diary-secret" aria-label="新建的邀请码">
              <h3>邀请已创建</h3>
              <p>请在离开此页前保存链接或邀请码。</p>
              <label>
                邀请链接
                <input
                  readOnly
                  value={created.share_url}
                  onFocus={(e) => e.target.select()}
                />
              </label>
              <label>
                邀请码
                <input
                  readOnly
                  value={created.token}
                  onFocus={(e) => e.target.select()}
                />
              </label>
              <div className="diary-toolbar">
                {[
                  ["复制链接", created.share_url],
                  ["复制邀请码", created.token],
                ].map(([label, value]) => (
                  <button
                    key={label}
                    onClick={() =>
                      void run(async () => {
                        await navigator.clipboard.writeText(value);
                        setNotice("已" + label + "。");
                      })
                    }
                  >
                    {label}
                  </button>
                ))}
                <button onClick={() => setCreated(undefined)}>关闭</button>
              </div>
            </div>
          )}
          <h2>已生成的邀请</h2>
          {!invites.length && <p>暂无邀请。</p>}
          <ul className="diary-list">
            {invites.map((invite) => (
              <li key={invite.id} className="diary-toolbar">
                <div className="diary-item">
                  <strong>{invite.label}</strong>{" "}
                  <small>
                    {invite.token_hint}… · {statusLabel[invite.status]}
                  </small>
                  <p>
                    {invite.scope === "all"
                      ? "全部开放日记"
                      : "指定 " + invite.diary_ids.length + " 篇"}
                    {" · 已读 " +
                      invite.view_count +
                      (invite.max_views ? " / " + invite.max_views : "") +
                      " 次"}
                    {" · IP " +
                      invite.unique_ips +
                      " · 设备 " +
                      invite.unique_devices}
                  </p>
                  <p>
                    {invite.expires_at
                      ? "到期 " + displayTime(invite.expires_at)
                      : "长期有效"}
                    {invite.last_used
                      ? " · 最近使用 " + displayTime(invite.last_used)
                      : ""}
                  </p>
                  {invite.note && <p>{invite.note}</p>}
                  {(invite.unique_ips > 1 || invite.unique_devices > 1) && (
                    <p className="warning">
                      多个 IP 或设备使用过此邀请，可能被转发。
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  disabled={busy}
                  aria-expanded={editingInviteId === invite.id}
                  onClick={() =>
                    setEditingInviteId((current) =>
                      current === invite.id ? undefined : invite.id,
                    )
                  }
                >
                  {editingInviteId === invite.id ? "收起" : "修改有效期"}
                </button>
                <button
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      await send(
                        "/diary-invites/" + invite.id,
                        { revoked: !invite.revoked },
                        "PATCH",
                      );
                      await loadInvites();
                    })
                  }
                >
                  {invite.revoked ? "恢复" : "吊销"}
                </button>
                <button
                  disabled={busy}
                  onClick={() => {
                    if (!window.confirm("删除这条邀请？历史访问记录会保留。"))
                      return;
                    void run(async () => {
                      await api("/diary-invites/" + invite.id, {
                        method: "DELETE",
                      });
                      setCreated(undefined);
                      setEditingInviteId((current) =>
                        current === invite.id ? undefined : current,
                      );
                      await loadInvites();
                    });
                  }}
                >
                  删除
                </button>
                {editingInviteId === invite.id && (
                  <InviteEditForm
                    invite={invite}
                    busy={busy}
                    onCancel={() => setEditingInviteId(undefined)}
                    onSave={(patchData) =>
                      run(async () => {
                        await send(
                          "/diary-invites/" + invite.id,
                          patchData,
                          "PATCH",
                        );
                        setEditingInviteId(undefined);
                        await loadInvites();
                        setNotice("邀请有效期已更新。");
                      })
                    }
                  />
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      {tab === "views" && <VisitLog invites={invites} />}
      {exportingImage && (
        <Suspense fallback={null}>
          <DiaryImageExport
            diary={exportingImage}
            onClose={() => setExportingImage(undefined)}
          />
        </Suspense>
      )}
    </section>
  );
}

function InviteEditForm({
  invite,
  busy,
  onSave,
  onCancel,
}: {
  invite: DiaryInvite;
  busy: boolean;
  onSave: (patch: {
    expires_at?: string | null;
    max_views?: number | null;
  }) => Promise<void>;
  onCancel: () => void;
}) {
  const [expiryMode, setExpiryMode] = useState<"keep" | "days" | "never">(
    invite.status === "expired" ? "days" : "keep",
  );
  const [days, setDays] = useState("7");
  const [maxViews, setMaxViews] = useState(
    invite.max_views ? String(invite.max_views) : "",
  );

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const patchData: {
      expires_at?: string | null;
      max_views?: number | null;
    } = {};
    if (expiryMode === "never") {
      patchData.expires_at = null;
    } else if (expiryMode === "days") {
      patchData.expires_at = new Date(
        Date.now() + Number(days) * 86400000,
      ).toISOString();
    }
    const nextMaxViews = maxViews.trim() ? Number(maxViews) : null;
    if (nextMaxViews !== invite.max_views) {
      patchData.max_views = nextMaxViews;
    }
    if (!Object.keys(patchData).length) {
      onCancel();
      return;
    }
    void onSave(patchData);
  }

  return (
    <form className="diary-form diary-invite-edit" onSubmit={submit}>
      <fieldset disabled={busy} className="diary-form-fields">
        <label>
          有效期设置
          <select
            value={expiryMode}
            onChange={(e) =>
              setExpiryMode(e.target.value as "keep" | "days" | "never")
            }
          >
            <option value="keep">
              保持不变（
              {invite.expires_at
                ? "到期 " + displayTime(invite.expires_at)
                : "长期有效"}
              ）
            </option>
            <option value="days">从现在起重新计时</option>
            <option value="never">设为长期有效</option>
          </select>
        </label>
        {expiryMode === "days" && (
          <label>
            有效天数
            <input
              type="number"
              required
              min={1}
              max={36525}
              step={1}
              value={days}
              onChange={(e) => setDays(e.target.value)}
            />
          </label>
        )}
        <label>
          查看次数上限
          <input
            type="number"
            min={1}
            step={1}
            value={maxViews}
            onChange={(e) => setMaxViews(e.target.value)}
            placeholder="留空则不限次数"
          />
          {invite.view_count > 0 && (
            <small>当前已读 {invite.view_count} 次</small>
          )}
        </label>
        <div className="diary-toolbar diary-full">
          <button type="submit" className="primary" disabled={busy}>
            保存设置
          </button>
          <button type="button" disabled={busy} onClick={onCancel}>
            取消
          </button>
        </div>
      </fieldset>
    </form>
  );
}

function InviteForm({
  entries,
  busy,
  create,
}: {
  entries: ListItem[];
  busy: boolean;
  create: (values: unknown) => Promise<void>;
}) {
  const [scope, setScope] = useState("all");
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const days = Number(data.get("days"));
    const max = Number(data.get("max_views"));
    void create({
      label: data.get("label"),
      scope,
      diary_ids: data.getAll("id"),
      note: data.get("note"),
      expires_at: days
        ? new Date(Date.now() + days * 86400000).toISOString()
        : null,
      max_views: max || null,
    });
  }
  return (
    <form className="diary-form" onSubmit={submit}>
      <fieldset disabled={busy} className="diary-form-fields">
        <label>
          访客备注名
          <input name="label" required maxLength={120} placeholder="例如小明" />
        </label>
        <label>
          阅读范围
          <select value={scope} onChange={(e) => setScope(e.target.value)}>
            <option value="all">全部允许受邀查看的日记</option>
            <option value="selected">指定篇目</option>
          </select>
        </label>
        {scope === "selected" && (
          <fieldset className="diary-full diary-checkboxes">
            <legend>选择开放篇目</legend>
            {entries.length ? (
              entries.map((entry) => (
                <label key={entry.id}>
                  <input type="checkbox" name="id" value={entry.id} />
                  {entry.title}
                </label>
              ))
            ) : (
              <p>请先编辑日记，将可见性设为受邀可见。</p>
            )}
          </fieldset>
        )}
        <label>
          有效天数
          <input
            name="days"
            type="number"
            min={1}
            max={36525}
            step={1}
            placeholder="留空则长期有效"
          />
        </label>
        <label>
          查看次数上限
          <input
            name="max_views"
            type="number"
            min={1}
            step={1}
            placeholder="留空则不限次数"
          />
        </label>
        <label className="diary-full">
          备注
          <input name="note" maxLength={1000} />
        </label>
        <button
          type="submit"
          className="primary"
          disabled={scope === "selected" && !entries.length}
        >
          生成链接和邀请码
        </button>
      </fieldset>
    </form>
  );
}

function VisitLog({ invites }: { invites: DiaryInvite[] }) {
  const [rows, setRows] = useState<DiaryView[]>([]);
  const [invite, setInvite] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(true);
  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams({ limit: "200" });
    if (invite) query.set("invite_id", invite);
    setBusy(true);
    setError("");
    void api<DiaryView[]>("/diary-views?" + query, {
      signal: controller.signal,
    })
      .then((data) => {
        if (!controller.signal.aborted) setRows(data);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => controller.abort();
  }, [invite, refresh]);

  const visitorOptions = new Map(
    invites.map((item) => [
      item.id,
      item.label + " · " + item.token_hint + "…",
    ]),
  );
  for (const row of rows)
    if (row.invite_id && !visitorOptions.has(row.invite_id))
      visitorOptions.set(
        row.invite_id,
        (row.viewer_label || "未知访客") + "（已删除邀请）",
      );

  return (
    <section className="diary-card">
      <div className="diary-toolbar">
        <label>
          访客
          <select value={invite} onChange={(e) => setInvite(e.target.value)}>
            <option value="">全部访客</option>
            {Array.from(visitorOptions, ([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <button onClick={() => setRefresh(refresh + 1)} disabled={busy}>
          刷新记录
        </button>
      </div>
      {error && (
        <p role="alert" className="warning">
          {error}
        </p>
      )}
      {busy ? (
        <p role="status">正在读取访问记录…</p>
      ) : !rows.length ? (
        <p>暂无访问记录。</p>
      ) : (
        <div className="diary-table">
          <table>
            <caption>最近 {rows.length} 条访问记录</caption>
            <thead>
              <tr>
                {[
                  "访客",
                  "动作",
                  "日记",
                  "时间（北京时间）",
                  "大致地点",
                  "设备",
                  "IP",
                  "来源",
                ].map((label) => (
                  <th key={label} scope="col">
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  <td>{row.viewer_label || "未知访客"}</td>
                  <td>{actionLabel[row.action]}</td>
                  <td>{row.diary_title || "—"}</td>
                  <td>{displayTime(row.viewed_at)}</td>
                  <td>
                    {[row.country, row.region, row.city]
                      .filter(Boolean)
                      .join(" · ") || "—"}
                  </td>
                  <td title={row.user_agent || undefined}>
                    {row.device || "—"}
                  </td>
                  <td>{row.ip || "—"}</td>
                  <td>{row.referer || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
