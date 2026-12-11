import { b64, cookie, hash, isOwner, sameOrigin } from "./auth";
import { DEFAULT_DIARY_VISIBILITY } from "../shared/diary";
import { jsonBody, limitedBody } from "./request-body";
import { Env, HttpError, json, now } from "./types";
import type { Diary, DiaryInvite, DiaryView } from "../shared/diary";

const collection = "/api/private-diaries";
const shares = "/api/diary-share";
const invites = "/api/diary-invites";
const views = "/api/diary-views";
const inviteCookie = "diary_invite";
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const tokenPattern = /^[A-Za-z0-9_-]{32}$/;
const available = "i.revoked=0 AND (i.expires_at IS NULL OR i.expires_at>?)";
const remaining = "(i.max_views IS NULL OR i.view_count<i.max_views)";
const scope =
  "d.archived=0 AND d.visibility='invite' AND (i.scope='all' OR EXISTS (SELECT 1 FROM json_each(i.diary_ids) WHERE value=d.id))";
const summary = "d.id,d.title,d.date,d.tags,d.description";
const inviteColumns =
  "i.id,i.label,i.token_hint,i.scope,i.diary_ids,i.max_views,i.view_count,i.expires_at,i.revoked,i.note,i.created,i.last_used";

type DiaryRow = Omit<Diary, "tags"> & { tags: string };
type InviteRow = Omit<DiaryInvite, "diary_ids" | "status"> & {
  diary_ids: string;
};
type MediaRow = {
  id: string;
  diary_id: string;
  name: string;
  type: string;
};
type InviteIdentity = { id: string; label: string };

function withTags<T extends { tags: string }>(row: T) {
  return { ...row, tags: JSON.parse(row.tags) as string[] };
}

function inviteStatus(
  row: Pick<InviteRow, "revoked" | "expires_at" | "max_views" | "view_count">,
  at: string,
) {
  if (row.revoked) return "revoked";
  if (row.expires_at && row.expires_at <= at) return "expired";
  if (row.max_views !== null && row.view_count >= row.max_views)
    return "exhausted";
  return "active";
}

function publicInvite(row: InviteRow, at: string) {
  return {
    ...row,
    diary_ids: JSON.parse(row.diary_ids),
    status: inviteStatus(row, at),
  };
}

function empty(status = 204, headers?: HeadersInit) {
  const result = new Headers(headers);
  result.set("Cache-Control", "private, no-store");
  return new Response(null, { status, headers: result });
}

function textField(
  value: unknown,
  max: number,
  label: string,
  required = false,
) {
  if (value === undefined && !required) return "";
  if (
    typeof value !== "string" ||
    value.length > max ||
    (required && !value.trim())
  )
    throw new HttpError(400, label + "格式或长度不正确。");
  return value.trim();
}

async function diaryValues(
  request: Request,
  defaultVisibility: typeof DEFAULT_DIARY_VISIBILITY | null = null,
) {
  const data = await jsonBody(request);
  const title = textField(data?.title, 200, "标题", true);
  const date = textField(data.date, 40, "日期", true);
  const calendarDate = /^\d{4}-\d\d-\d\d/.exec(date)?.[0] || "";
  const parsedDate = new Date(calendarDate);
  if (
    !/^\d{4}-\d\d-\d\d(?:[ T](?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?)?$/.test(
      date,
    ) ||
    !Number.isFinite(parsedDate.getTime()) ||
    parsedDate.toISOString().slice(0, 10) !== calendarDate
  )
    throw new HttpError(400, "日记日期不正确。");
  const body: unknown = data.body ?? "";
  if (typeof body !== "string" || body.length > 1_000_000)
    throw new HttpError(400, "正文格式不正确或过长。");
  const tags: unknown = data.tags ?? [];
  if (!Array.isArray(tags) || tags.length > 50)
    throw new HttpError(400, "标签须为数组，最多 50 个。");
  const visibility: unknown = data.visibility ?? defaultVisibility;
  if (visibility !== null && visibility !== "owner" && visibility !== "invite")
    throw new HttpError(400, "请选择日记可见性。");
  return [
    title,
    body,
    date.replace("T", " "),
    JSON.stringify([
      ...new Set(tags.map((tag) => textField(tag, 60, "标签", true))),
    ]),
    textField(data.description, 2000, "简介"),
    visibility,
  ] as const;
}

function validMedia(type: string, bytes: Uint8Array) {
  const starts = (offset: number, text: string) =>
    String.fromCharCode(...bytes.slice(offset, offset + text.length)) === text;
  switch (type) {
    case "image/jpeg":
      return starts(0, "\xff\xd8\xff");
    case "image/png":
      return starts(0, "\x89PNG\r\n\x1a\n");
    case "image/gif":
      return starts(0, "GIF87a") || starts(0, "GIF89a");
    case "image/webp":
      return starts(0, "RIFF") && starts(8, "WEBP");
    case "application/pdf":
      return starts(0, "%PDF-");
    default:
      return false;
  }
}

async function uploadMedia(request: Request, env: Env, diaryId: string) {
  const bytes = await limitedBody(request, 10 * 1024 * 1024);
  const type = request.headers.get("Content-Type") || "";
  if (!validMedia(type, bytes))
    throw new HttpError(400, "请选择有效的 JPG、PNG、WebP、GIF 或 PDF 文件。");
  let name: string;
  try {
    name = Array.from(
      decodeURIComponent(
        request.headers.get("X-File-Name") || "attachment",
      ).replace(/[\\/\u0000-\u001f\u007f]/g, "_"),
    )
      .slice(0, 150)
      .join("");
  } catch {
    throw new HttpError(400, "文件名格式不正确。");
  }
  const id = crypto.randomUUID();
  await env.MEDIA.put("diary/" + id, bytes, {
    httpMetadata: { contentType: type },
  });
  let inserted = false;
  try {
    const result = await env.DB.prepare(
      "INSERT INTO diary_media(id,diary_id,name,type,size,created) SELECT ?,id,?,?,?,? FROM private_diaries WHERE id=? AND archived=0",
    )
      .bind(id, name, type, bytes.length, now(), diaryId)
      .run();
    inserted = !!result.meta.changes;
  } catch (error) {
    // A failed response can follow a committed write. Check before removing its object.
    if (
      await env.DB.prepare("SELECT id FROM diary_media WHERE id=?")
        .bind(id)
        .first()
    ) {
      inserted = true;
    } else {
      await env.MEDIA.delete("diary/" + id);
      throw error;
    }
  }
  if (!inserted) {
    await env.MEDIA.delete("diary/" + id);
    throw new HttpError(404, "日记不存在或已进入回收站。");
  }
  return json({ id, name, type, url: collection + "/media/" + id }, 201);
}

async function serveMedia(env: Env, media: MediaRow) {
  const object = await env.MEDIA.get("diary/" + media.id);
  if (!object) throw new HttpError(404, "附件不存在。");
  const encodedName = encodeURIComponent(media.name).replace(
    /[!'()*]/g,
    (ch) => "%" + ch.charCodeAt(0).toString(16).toUpperCase(),
  );
  return new Response(object.body, {
    headers: {
      "Cache-Control": "private, no-store",
      "Content-Type": media.type,
      "Content-Disposition":
        (media.type === "application/pdf" ? "attachment" : "inline") +
        "; filename*=UTF-8''" +
        encodedName,
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
    },
  });
}

function inviteCookieHeader(request: Request, value: string, age: number) {
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  return {
    "Set-Cookie":
      inviteCookie +
      "=" +
      value +
      "; Path=" +
      shares +
      "; HttpOnly; SameSite=Lax; Max-Age=" +
      age +
      secure,
  };
}

async function inviteByToken(env: Env, token: unknown) {
  if (typeof token !== "string" || !tokenPattern.test(token)) return null;
  return env.DB.prepare(
    "SELECT " + inviteColumns + " FROM diary_invites i WHERE i.token_hash=?",
  )
    .bind(await hash(token))
    .first<InviteRow>();
}

function auditDetails(request: Request) {
  const agent = request.headers.get("User-Agent")?.slice(0, 512) || null;
  const ua = agent || "";
  const platform = /iPhone/i.test(ua)
    ? "iPhone"
    : /iPad/i.test(ua)
      ? "iPad"
      : /Android/i.test(ua)
        ? "Android"
        : /Windows/i.test(ua)
          ? "Windows"
          : /Macintosh|Mac OS/i.test(ua)
            ? "macOS"
            : /Linux/i.test(ua)
              ? "Linux"
              : "未知系统";
  const browser = /MicroMessenger/i.test(ua)
    ? "微信"
    : /Edg(?:e|A|iOS)?\//i.test(ua)
      ? "Edge"
      : /Firefox|FxiOS/i.test(ua)
        ? "Firefox"
        : /Chrome|CriOS/i.test(ua)
          ? "Chrome"
          : /Safari/i.test(ua)
            ? "Safari"
            : "未知浏览器";
  const referer = URL.parse(request.headers.get("Referer") || "");
  return [
    request.headers.get("CF-Connecting-IP")?.slice(0, 64) || null,
    request.cf?.country ?? null,
    request.cf?.region ?? null,
    request.cf?.city ?? null,
    agent,
    agent ? platform + " · " + browser : null,
    referer && (referer.protocol === "https:" || referer.protocol === "http:")
      ? (referer.origin + referer.pathname).slice(0, 512)
      : null,
  ] as const;
}

async function denied(
  request: Request,
  env: Env,
  at: string,
  invite?: InviteIdentity | null,
  diaryId?: string,
) {
  await env.DB.prepare(
    "INSERT INTO diary_views(id,diary_id,invite_id,viewer_label,action,ip,country,region,city,user_agent,device,referer,viewed_at) VALUES(?,?,?,?,'denied',?,?,?,?,?,?,?,?)",
  )
    .bind(
      crypto.randomUUID(),
      diaryId ?? null,
      invite?.id ?? null,
      invite?.label ?? null,
      ...auditDetails(request),
      at,
    )
    .run();
}

function inviteDeniedReason(
  invite: Pick<InviteRow, "revoked" | "expires_at" | "max_views" | "view_count">,
  at: string,
) {
  switch (inviteStatus(invite, at)) {
    case "revoked":
      return "此邀请已被主人吊销，无法继续访问。";
    case "expired":
      return "此邀请已过期，请联系主人延长有效期。";
    case "exhausted":
      return "此邀请的查看次数已用完，请联系主人增加次数或重新邀请。";
    default:
      return null;
  }
}

export async function diaryShare(request: Request, env: Env, url: URL) {
  const path = url.pathname.slice(shares.length + 1);
  const method = request.method;
  const at = now();
  if (method === "POST" && (path === "unlock" || path === "logout")) {
    sameOrigin(request, env);
    if (path === "logout")
      return empty(204, inviteCookieHeader(request, "", 0));
    let token: unknown;
    try {
      token = (await jsonBody(request, 4096))?.token;
    } catch (error) {
      await denied(request, env, at);
      throw error;
    }
    const invite = await inviteByToken(env, token);
    if (!invite) {
      await denied(request, env, at);
      if (typeof token !== "string" || !token.trim())
        throw new HttpError(403, "请输入邀请码。");
      if (!tokenPattern.test(token))
        throw new HttpError(403, "邀请码格式不正确，请确认是否完整复制。");
      throw new HttpError(403, "邀请码不存在或已被删除，请确认是否输入正确。");
    }
    const reason = inviteDeniedReason(invite, at);
    if (reason) {
      await denied(request, env, at, invite);
      throw new HttpError(403, reason);
    }
    const proof = b64(crypto.getRandomValues(new Uint8Array(24)));
    const maxAge = 7 * 86400;
    const age = invite.expires_at
      ? Math.min(
          maxAge,
          Math.max(
            1,
            Math.ceil((Date.parse(invite.expires_at) - Date.parse(at)) / 1000),
          ),
        )
      : maxAge;
    return empty(204, inviteCookieHeader(request, token + "." + proof, age));
  }

  const [route, id = "", extra] = path.split("/");
  const isList = route === "list" && !id && extra === undefined;
  const isEntry = route === "entry" && uuid.test(id) && extra === undefined;
  const isMedia = route === "media" && uuid.test(id) && extra === undefined;
  if (method !== "GET" || !(isList || isEntry || isMedia))
    throw new HttpError(404, "接口不存在。");

  const owner = await isOwner(request, env);
  if (owner && isList) {
    const result = await env.DB.prepare(
      "SELECT " +
        summary +
        " FROM private_diaries d WHERE d.archived=0 ORDER BY d.date DESC,d.id",
    ).all<DiaryRow>();
    return json({
      owner,
      label: env.OWNER_LOGIN,
      diaries: result.results.map(withTags),
    });
  }
  if (owner && isEntry) {
    const row = await env.DB.prepare(
      "SELECT " +
        summary +
        ",d.body FROM private_diaries d WHERE d.id=? AND d.archived=0",
    )
      .bind(id)
      .first<DiaryRow>();
    if (!row) throw new HttpError(404, "日记不存在。");
    return sharedEntry(row);
  }
  if (owner && isMedia) {
    const media = await env.DB.prepare(
      "SELECT m.* FROM diary_media m JOIN private_diaries d ON d.id=m.diary_id WHERE m.id=? AND d.archived=0",
    )
      .bind(id)
      .first<MediaRow>();
    if (!media) throw new HttpError(404, "附件不存在。");
    return serveMedia(env, media);
  }

  const [token, proof = "", suffix] = (
    cookie(request, inviteCookie) || ""
  ).split(".");
  const invite =
    tokenPattern.test(proof) && suffix === undefined
      ? await inviteByToken(env, token)
      : null;
  if (!invite) {
    if (isEntry || token)
      await denied(request, env, at, null, isEntry ? id : undefined);
    throw new HttpError(
      isMedia ? 403 : 401,
      token
        ? "此邀请已被删除或已失效，请重新输入邀请码。"
        : "请输入有效邀请码。",
    );
  }

  // A browser that spends the final view may still load that entry's attachments.
  const receipt = await hash(invite.id + "." + proof);
  if (isMedia) {
    const media = await env.DB.prepare(
      "SELECT m.* FROM diary_media m JOIN private_diaries d ON d.id=m.diary_id JOIN diary_invites i ON i.id=? " +
        "WHERE m.id=? AND " +
        available +
        " AND " +
        scope +
        " AND (" +
        remaining +
        " OR EXISTS (SELECT 1 FROM diary_views v WHERE v.diary_id=d.id AND v.invite_id=i.id AND v.action='read' AND substr(v.id,1,43)=?))",
    )
      .bind(invite.id, id, at, receipt)
      .first<MediaRow>();
    if (!media) {
      const reason = inviteDeniedReason(invite, at);
      throw new HttpError(403, reason || "此邀请无权查看此附件，或附件不存在。");
    }
    return serveMedia(env, media);
  }

  const event = (isEntry ? receipt + ":" : "") + crypto.randomUUID();
  const fields =
    "INSERT INTO diary_views(id,diary_id,diary_title,invite_id,viewer_label,action,ip,country,region,city,user_agent,device,referer,viewed_at) ";
  const data = auditDetails(request);
  if (isList) {
    const [logged, , entries] = await env.DB.batch<DiaryRow>([
      env.DB.prepare(
        fields +
          "SELECT ?,NULL,NULL,i.id,i.label,'list',?,?,?,?,?,?,?,? FROM diary_invites i WHERE i.id=? AND " +
          available +
          " AND " +
          remaining,
      ).bind(event, ...data, at, invite.id, at),
      env.DB.prepare(
        "UPDATE diary_invites SET last_used=? WHERE id=(SELECT invite_id FROM diary_views WHERE id=?)",
      ).bind(at, event),
      env.DB.prepare(
        "SELECT " +
          summary +
          " FROM diary_views v JOIN diary_invites i ON i.id=v.invite_id JOIN private_diaries d ON " +
          scope +
          " WHERE v.id=? ORDER BY d.date DESC,d.id",
      ).bind(event),
    ]);
    if (logged.meta.changes)
      return json({
        owner: false,
        label: invite.label,
        diaries: entries.results.map(withTags),
      });
  } else {
    // D1 batches commit the authorization, read count and audit event together.
    const [, , entries] = await env.DB.batch<DiaryRow>([
      env.DB.prepare(
        fields +
          "SELECT ?,d.id,d.title,i.id,i.label,'read',?,?,?,?,?,?,?,? FROM diary_invites i JOIN private_diaries d ON d.id=? WHERE i.id=? AND " +
          available +
          " AND " +
          remaining +
          " AND " +
          scope,
      ).bind(event, ...data, at, id, invite.id, at),
      env.DB.prepare(
        "UPDATE diary_invites SET view_count=view_count+1,last_used=? WHERE id=(SELECT invite_id FROM diary_views WHERE id=?)",
      ).bind(at, event),
      env.DB.prepare(
        "SELECT " +
          summary +
          ",d.body FROM diary_views v JOIN private_diaries d ON d.id=v.diary_id WHERE v.id=?",
      ).bind(event),
    ]);
    if (entries.results[0]) return sharedEntry(entries.results[0]);
  }
  await denied(request, env, at, invite, isEntry ? id : undefined);
  const latest =
    (await env.DB.prepare(
      "SELECT revoked,expires_at,max_views,view_count FROM diary_invites WHERE id=?",
    )
      .bind(invite.id)
      .first<
        Pick<InviteRow, "revoked" | "expires_at" | "max_views" | "view_count">
      >()) || invite;
  const reason = inviteDeniedReason(latest, at);
  if (reason) throw new HttpError(403, reason);
  if (isEntry) {
    const target = await env.DB.prepare(
      "SELECT visibility,archived FROM private_diaries WHERE id=?",
    )
      .bind(id)
      .first<{ visibility: string; archived: number }>();
    if (!target || target.archived)
      throw new HttpError(403, "这篇日记不存在或已被主人移入回收站。");
    if (target.visibility !== "invite")
      throw new HttpError(403, "这篇日记目前仅主人可见，暂不对访客开放。");
    throw new HttpError(403, "此邀请未包含这篇日记的阅读权限。");
  }
  throw new HttpError(403, "暂时无法验证邀请权限，请稍后重试。");
}

function sharedEntry(row: DiaryRow) {
  return json({
    ...withTags(row),
    body: row.body.replaceAll(collection + "/media/", shares + "/media/"),
  });
}

function parseMaxViews(value: unknown) {
  if (value === null || value === undefined) return null;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1)
    throw new HttpError(400, "查看次数上限须为正整数。");
  return value;
}

function parseExpiresAt(value: unknown, at: string) {
  if (value === null || value === undefined) return null;
  const expiryMs = typeof value === "string" ? Date.parse(value) : NaN;
  if (!Number.isFinite(expiryMs) || expiryMs <= Date.parse(at))
    throw new HttpError(400, "过期时间须晚于当前时间。");
  return new Date(expiryMs).toISOString();
}

async function diaryInvites(request: Request, env: Env, url: URL) {
  const at = now();
  if (url.pathname === invites && request.method === "GET") {
    const result = await env.DB.prepare(
      "SELECT " +
        inviteColumns +
        ",COUNT(DISTINCT CASE WHEN v.action!='denied' THEN v.ip END) AS unique_ips," +
        "COUNT(DISTINCT CASE WHEN v.action!='denied' THEN v.user_agent END) AS unique_devices " +
        "FROM diary_invites i LEFT JOIN diary_views v ON v.invite_id=i.id GROUP BY i.id ORDER BY i.created DESC,i.id",
    ).all<InviteRow>();
    return json(result.results.map((row) => publicInvite(row, at)));
  }
  if (url.pathname === invites && request.method === "POST") {
    const value = await jsonBody(request, 64_000);
    const label = textField(value?.label, 120, "访客备注名", true);
    const note = textField(value.note, 1000, "备注");
    const scope = value.scope ?? "all";
    if (scope !== "all" && scope !== "selected")
      throw new HttpError(400, "请选择邀请范围。");
    const diaryIds: unknown = scope === "selected" ? value.diary_ids : [];
    if (
      !Array.isArray(diaryIds) ||
      (scope === "selected" && !diaryIds.length) ||
      diaryIds.length > 1000 ||
      !diaryIds.every((id) => typeof id === "string" && uuid.test(id))
    )
      throw new HttpError(400, "请选择有效的日记。");
    const selection = JSON.stringify([...new Set(diaryIds)]);
    if (
      scope === "selected" &&
      (await env.DB.prepare(
        "SELECT 1 FROM json_each(?) j WHERE NOT EXISTS (SELECT 1 FROM private_diaries d WHERE d.id=j.value AND d.archived=0 AND d.visibility='invite') LIMIT 1",
      )
        .bind(selection)
        .first())
    )
      throw new HttpError(400, "所选日记必须处于允许受邀查看的状态。");
    const maxViews = parseMaxViews(value.max_views);
    const expiresAt = parseExpiresAt(value.expires_at, at);
    const id = crypto.randomUUID();
    const token = b64(crypto.getRandomValues(new Uint8Array(24)));
    const hint = token.slice(0, 6);
    await env.DB.prepare(
      "INSERT INTO diary_invites(id,label,token_hash,token_hint,scope,diary_ids,max_views,expires_at,note,created) VALUES(?,?,?,?,?,?,?,?,?,?)",
    )
      .bind(
        id,
        label,
        await hash(token),
        hint,
        scope,
        selection,
        maxViews,
        expiresAt,
        note,
        at,
      )
      .run();
    return json(
      {
        id,
        token,
        token_hint: hint,
        share_url: (env.PUBLIC_ORIGIN || url.origin) + "/diary?k=" + token,
      },
      201,
    );
  }
  const id = url.pathname.slice(invites.length + 1);
  if (url.pathname.startsWith(invites + "/") && uuid.test(id)) {
    let result;
    if (request.method === "DELETE") {
      result = await env.DB.prepare("DELETE FROM diary_invites WHERE id=?")
        .bind(id)
        .run();
    } else if (request.method === "PATCH") {
      const value = await jsonBody(request, 4096);
      if (!value || typeof value !== "object" || Array.isArray(value))
        throw new HttpError(400, "请求格式不正确。");
      const updates: string[] = [];
      const params: unknown[] = [];
      if ("revoked" in value) {
        if (typeof value.revoked !== "boolean")
          throw new HttpError(400, "请选择吊销或恢复邀请。");
        updates.push("revoked=?");
        params.push(Number(value.revoked));
      }
      if ("expires_at" in value) {
        updates.push("expires_at=?");
        params.push(parseExpiresAt(value.expires_at, at));
      }
      if ("max_views" in value) {
        updates.push("max_views=?");
        params.push(parseMaxViews(value.max_views));
      }
      if (!updates.length)
        throw new HttpError(400, "请提供要修改的邀请设置。");
      result = await env.DB.prepare(
        "UPDATE diary_invites SET " + updates.join(",") + " WHERE id=?",
      )
        .bind(...params, id)
        .run();
    }
    if (result) {
      if (!result.meta.changes) throw new HttpError(404, "邀请不存在。");
      return empty();
    }
  }
  throw new HttpError(404, "接口不存在。");
}

export function diaryManagementPath(path: string) {
  return (
    path === collection ||
    path.startsWith(collection + "/") ||
    path === invites ||
    path.startsWith(invites + "/") ||
    path === views
  );
}

export async function diaryManagement(request: Request, env: Env, url: URL) {
  const path = url.pathname;
  const method = request.method;
  if (path === invites || path.startsWith(invites + "/"))
    return diaryInvites(request, env, url);
  if (path === views && method === "GET") {
    const inviteId = url.searchParams.get("invite_id");
    const diaryId = url.searchParams.get("diary_id");
    if ([inviteId, diaryId].some((id) => id !== null && !uuid.test(id)))
      throw new HttpError(400, "筛选条件不正确。");
    const limit = Number(url.searchParams.get("limit") ?? 100);
    if (!Number.isInteger(limit) || limit < 1)
      throw new HttpError(400, "记录条数不正确。");
    const filters = [];
    const params = [];
    if (inviteId) {
      filters.push("invite_id=?");
      params.push(inviteId);
    }
    if (diaryId) {
      filters.push("diary_id=?");
      params.push(diaryId);
    }
    const rows = await env.DB.prepare(
      "SELECT * FROM diary_views" +
        (filters.length ? " WHERE " + filters.join(" AND ") : "") +
        " ORDER BY viewed_at DESC,id DESC LIMIT ?",
    )
      .bind(...params, Math.min(limit, 500))
      .all<DiaryView>();
    return json(rows.results);
  }
  if (path === collection && method === "GET") {
    const rows = await env.DB.prepare(
      "SELECT " +
        summary +
        ",d.visibility,d.archived,d.created,d.updated FROM private_diaries d WHERE d.archived=? ORDER BY d.date DESC,d.id",
    )
      .bind(Number(url.searchParams.get("archived") === "1"))
      .all<DiaryRow>();
    return json(rows.results.map(withTags));
  }
  if (path === collection && method === "POST") {
    const columns = await diaryValues(request, DEFAULT_DIARY_VISIBILITY);
    const id = crypto.randomUUID();
    const at = now();
    const row = await env.DB.prepare(
      "INSERT INTO private_diaries(id,title,body,date,tags,description,visibility,created,updated) VALUES(?,?,?,?,?,?,?,?,?) RETURNING *",
    )
      .bind(id, ...columns, at, at)
      .first<DiaryRow>();
    return json(withTags(row!), 201);
  }
  if (!path.startsWith(collection + "/"))
    throw new HttpError(404, "接口不存在。");
  const [id, tail, extra] = path.slice(collection.length + 1).split("/");
  if (
    id === "media" &&
    method === "GET" &&
    uuid.test(tail || "") &&
    extra === undefined
  ) {
    const media = await env.DB.prepare(
      "SELECT m.* FROM diary_media m JOIN private_diaries d ON d.id=m.diary_id WHERE m.id=?",
    )
      .bind(tail)
      .first<MediaRow>();
    if (!media) throw new HttpError(404, "附件不存在。");
    return serveMedia(env, media);
  }
  if (!uuid.test(id) || extra !== undefined)
    throw new HttpError(404, "接口不存在。");
  if (tail === "media" && method === "POST")
    return uploadMedia(request, env, id);
  if (tail === "restore" && method === "POST") {
    const row = await env.DB.prepare(
      "UPDATE private_diaries SET archived=0,updated=? WHERE id=? AND archived=1 RETURNING *",
    )
      .bind(now(), id)
      .first<DiaryRow>();
    if (!row) throw new HttpError(404, "回收站中没有这篇日记。");
    return json(withTags(row));
  }
  if (tail !== undefined) throw new HttpError(404, "接口不存在。");
  if (method === "DELETE" && url.searchParams.get("permanent") === "1") {
    // Detach access before deleting R2 objects. Media rows allow retries after an R2 failure.
    const [deleted, media] = await env.DB.batch<{ id: string }>([
      env.DB.prepare(
        "DELETE FROM private_diaries WHERE id=? AND archived=1",
      ).bind(id),
      env.DB.prepare(
        "SELECT id FROM diary_media WHERE diary_id=? AND NOT EXISTS (SELECT 1 FROM private_diaries WHERE id=?)",
      ).bind(id, id),
    ]);
    if (
      !deleted.meta.changes &&
      !media.results.length &&
      (await env.DB.prepare("SELECT id FROM private_diaries WHERE id=?")
        .bind(id)
        .first())
    )
      throw new HttpError(409, "请先把日记移入回收站。");
    for (let start = 0; start < media.results.length; start += 1000)
      await env.MEDIA.delete(
        media.results
          .slice(start, start + 1000)
          .map((item) => "diary/" + item.id),
      );
    await env.DB.prepare(
      "DELETE FROM diary_media WHERE diary_id=? AND NOT EXISTS (SELECT 1 FROM private_diaries WHERE id=?)",
    )
      .bind(id, id)
      .run();
    return empty();
  }
  let row: DiaryRow | null = null;
  if (method === "GET")
    row = await env.DB.prepare("SELECT * FROM private_diaries WHERE id=?")
      .bind(id)
      .first<DiaryRow>();
  if (method === "PUT")
    row = await env.DB.prepare(
      "UPDATE private_diaries SET title=?,body=?,date=?,tags=?,description=?,visibility=COALESCE(?,visibility),updated=? WHERE id=? AND archived=0 RETURNING *",
    )
      .bind(...(await diaryValues(request)), now(), id)
      .first<DiaryRow>();
  if (method === "DELETE")
    row = await env.DB.prepare(
      "UPDATE private_diaries SET archived=1,updated=? WHERE id=? AND archived=0 RETURNING *",
    )
      .bind(now(), id)
      .first<DiaryRow>();
  if (!row) throw new HttpError(404, "日记不存在或操作不可用。");
  return method === "DELETE" ? empty() : json(withTags(row));
}
