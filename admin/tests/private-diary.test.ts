import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, before, beforeEach, test } from "node:test";
import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { newArticle } from "../shared/content";
import type {
  Diary,
  DiaryInvite,
  DiaryMedia,
  DiaryView,
} from "../shared/diary";

let mf: Miniflare;
let db: Awaited<ReturnType<Miniflare["getD1Database"]>>;
const origin = "https://studio.test";
const owner = "studio_session=test-diary-owner";
const share = "/diary-share";
const collection = "/private-diaries";
const jpg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x01, 0xff, 0xd9]);
const iphone =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_1) Safari/604.1 MicroMessenger/8.0";
const windows =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0 Safari/537.36";

before(async () => {
  const bundle = await build({
    entryPoints: ["worker/index.ts"],
    bundle: true,
    write: false,
    format: "esm",
    platform: "browser",
    target: "es2022",
  });
  mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: bundle.outputFiles[0].text,
      compatibilityDate: "2026-10-01",
      cf: false,
      d1Databases: ["DB"],
      r2Buckets: ["MEDIA"],
      bindings: { OWNER_LOGIN: "owner", PUBLIC_ORIGIN: origin },
    }),
  );
  db = await mf.getD1Database("DB");
  for (const name of [
    "0001_studio",
    "0002_management",
    "0003_private_diaries",
  ]) {
    const sql = readFileSync("migrations/" + name + ".sql", "utf8");
    const statements = sql
      .split(/;\s*(?:\r?\n|$)/)
      .map((statement) => statement.trim())
      .filter(Boolean);
    await db.batch(statements.map((statement) => db.prepare(statement)));
  }
});
after(async () => {
  await mf?.dispose();
});

beforeEach(async () => {
  for (const table of [
    "sessions",
    "diary_views",
    "diary_invites",
    "diary_media",
    "private_diaries",
  ])
    await db.prepare("DELETE FROM " + table).run();
  await db
    .prepare("INSERT INTO sessions(id,expires) VALUES(?,?)")
    .bind(
      createHash("sha256").update("test-diary-owner").digest("base64url"),
      Date.now() + 60_000,
    )
    .run();
});

function request(
  path: string,
  {
    method = "GET",
    data,
    bytes,
    cookie,
    headers,
    cf,
  }: {
    method?: string;
    data?: unknown;
    bytes?: Uint8Array<ArrayBuffer>;
    cookie?: string;
    headers?: Record<string, string>;
    cf?: NonNullable<Parameters<Miniflare["dispatchFetch"]>[1]>["cf"];
  } = {},
) {
  return mf.dispatchFetch(origin + "/api" + path, {
    method,
    cf,
    headers: {
      Origin: origin,
      ...(cookie ? { Cookie: cookie } : {}),
      ...(data !== undefined ? { "Content-Type": "application/json" } : {}),
      ...headers,
    },
    body: bytes || (data === undefined ? undefined : JSON.stringify(data)),
  });
}

const fields = {
  title: "Test diary",
  date: "2026-12-01 10:00:00",
  body: "**private**",
  tags: ["tag"],
  description: "Test description",
};
async function create(visibility?: "invite" | "owner", title = fields.title) {
  const response = await request(collection, {
    cookie: owner,
    method: "POST",
    data: { ...fields, title, visibility },
  });
  assert.equal(response.status, 201);
  return (await response.json()) as Diary;
}

async function invite(
  data: {
    label?: string;
    scope?: string;
    diary_ids?: string[];
    max_views?: number;
    expires_at?: string;
  } = {},
) {
  const response = await request("/diary-invites", {
    cookie: owner,
    method: "POST",
    data: { label: "小明", ...data },
  });
  assert.equal(response.status, 201);
  return (await response.json()) as {
    id: string;
    token: string;
    token_hint: string;
    share_url: string;
  };
}
async function unlock(token: string) {
  const response = await request(share + "/unlock", {
    method: "POST",
    data: { token },
  });
  assert.equal(response.status, 204);
  const header = response.headers.get("Set-Cookie")!;
  assert.match(
    header,
    /Path=\/api\/diary-share; HttpOnly; SameSite=Lax; Max-Age=\d+; Secure$/,
  );
  return header.split(";")[0];
}
async function upload(id: string, bytes = jpg, type = "image/jpeg") {
  return request(collection + "/" + id + "/media", {
    cookie: owner,
    method: "POST",
    bytes,
    headers: {
      "Content-Type": type,
      "X-File-Name": encodeURIComponent("私密.jpg"),
    },
  });
}
const lists = (cookie: string) => request(share + "/list", { cookie });
const read = (id: string, cookie: string) =>
  request(share + "/entry/" + id, { cookie });

test("owner endpoints require a valid owner session and same-origin writes", async () => {
  for (const endpoint of [collection, "/diary-invites", "/diary-views"])
    assert.equal((await request(endpoint)).status, 401);
  assert.equal(
    (
      await request(collection, {
        cookie: owner,
        method: "POST",
        data: fields,
        headers: { Origin: "https://elsewhere.test" },
      })
    ).status,
    403,
  );
  const sharing = await invite();
  const cookie = await unlock(sharing.token);
  assert.equal((await request(collection, { cookie })).status, 401);
  assert.equal((await request(share + "/list")).status, 401);
  assert.equal(
    (
      await request(share + "/logout", {
        cookie,
        method: "POST",
        headers: { Origin: "https://elsewhere.test" },
      })
    ).status,
    403,
  );
  const logout = await request(share + "/logout", { cookie, method: "POST" });
  assert.equal(logout.status, 204);
  assert.match(logout.headers.get("Set-Cookie")!, /Max-Age=0/);
});

test("owner can create, update, archive, restore and permanently remove a diary", async () => {
  const entry = await create();
  assert.equal(entry.visibility, "invite");
  assert.equal(entry.archived, 0);
  assert.deepEqual(entry.tags, ["tag"]);
  assert.equal((await read(entry.id, owner)).status, 200);
  const location = collection + "/" + entry.id;
  let response = await request(location, {
    cookie: owner,
    method: "PUT",
    data: { ...fields, title: "Revised" },
  });
  assert.equal(response.status, 200);
  assert.equal(((await response.json()) as Diary).title, "Revised");
  assert.equal(
    (
      await request(location + "?permanent=1", {
        cookie: owner,
        method: "DELETE",
      })
    ).status,
    409,
  );
  assert.equal(
    (await request(location, { cookie: owner, method: "DELETE" })).status,
    204,
  );
  assert.equal((await read(entry.id, owner)).status, 404);
  response = await request(collection + "?archived=1", { cookie: owner });
  assert.equal(((await response.json()) as Diary[])[0].id, entry.id);
  assert.equal(
    (await request(location + "/restore", { cookie: owner, method: "POST" }))
      .status,
    200,
  );
  assert.equal(
    (await request(location, { cookie: owner, method: "DELETE" })).status,
    204,
  );
  assert.equal(
    (
      await request(location + "?permanent=1", {
        cookie: owner,
        method: "DELETE",
      })
    ).status,
    204,
  );
  assert.equal((await request(location, { cookie: owner })).status, 404);
});

test("explicit owner visibility survives an edit that omits visibility", async () => {
  const entry = await create("owner");
  const response = await request(collection + "/" + entry.id, {
    cookie: owner,
    method: "PUT",
    data: { ...fields, title: "Revised privately" },
  });
  assert.equal(response.status, 200);
  assert.equal(((await response.json()) as Diary).visibility, "owner");
  assert.equal(
    (await read(entry.id, await unlock((await invite()).token))).status,
    403,
  );
});

test("visibility backfill also updates archived diaries while keeping them in the trash", async () => {
  const active = await create("owner");
  const archived = await create("owner", "Archived private diary");
  assert.equal(
    (
      await request(collection + "/" + archived.id, {
        method: "DELETE",
        cookie: owner,
      })
    ).status,
    204,
  );
  await db
    .prepare(
      readFileSync("migrations/0004_diary_invite_visibility.sql", "utf8"),
    )
    .run();
  for (const entry of [active, archived]) {
    const response = await request(collection + "/" + entry.id, {
      cookie: owner,
    });
    const saved = (await response.json()) as Diary;
    assert.equal(saved.visibility, "invite");
    assert.equal(saved.archived, entry.id === archived.id ? 1 : 0);
  }
  const cookie = await unlock((await invite()).token);
  assert.equal((await read(active.id, cookie)).status, 200);
  assert.equal((await read(archived.id, cookie)).status, 403);
});

test("old public diary drafts cannot enter the public publishing queue", async () => {
  const response = await request("/drafts", {
    cookie: owner,
    method: "POST",
    data: {
      payload: {
        ...newArticle("diary"),
        title: "Old diary",
        body: "Legacy body",
      },
    },
  });
  assert.equal(response.status, 201);
  const draft = (await response.json()) as { id: string; version: number };
  assert.equal(
    (
      await request("/publications", {
        cookie: owner,
        method: "POST",
        data: {
          draftId: draft.id,
          version: draft.version,
        },
      })
    ).status,
    409,
  );
});

test("token is shown once and invitation scope isolates private, unselected and archived entries", async () => {
  const primary = await create("invite");
  const other = await create("invite", "Other shared diary");
  const hidden = await create("owner", "Owner diary");
  const archived = await create("invite", "Archived diary");
  const selected = await invite({
    scope: "selected",
    diary_ids: [primary.id, archived.id],
  });
  assert.equal(selected.token.length, 32);
  assert.equal(selected.share_url, origin + "/diary?k=" + selected.token);
  const row = await db
    .prepare("SELECT token_hash,token_hint FROM diary_invites WHERE id=?")
    .bind(selected.id)
    .first();
  assert.equal(
    row?.token_hash,
    createHash("sha256").update(selected.token).digest("base64url"),
  );
  assert.equal(row?.token_hint, selected.token.slice(0, 6));
  const stored = await request("/diary-invites", { cookie: owner });
  assert.ok(!(await stored.text()).includes(selected.token));
  assert.equal(
    (
      await request(collection + "/" + archived.id, {
        method: "DELETE",
        cookie: owner,
      })
    ).status,
    204,
  );
  const cookie = await unlock(selected.token);
  const response = await lists(cookie);
  assert.equal(response.status, 200);
  const result = (await response.json()) as { diaries: Diary[] };
  assert.deepEqual(
    result.diaries.map((item) => item.id),
    [primary.id],
  );
  assert.equal("body" in result.diaries[0], false);
  assert.equal(
    "body" in
      (
        (await (await request(collection, { cookie: owner })).json()) as Diary[]
      )[0],
    false,
  );
  for (const entry of [other, hidden, archived])
    assert.equal((await read(entry.id, cookie)).status, 403);
  assert.equal((await read(primary.id, cookie)).status, 200);
  const general = await unlock((await invite()).token);
  const openList = (await (await lists(general)).json()) as {
    diaries: Diary[];
  };
  assert.deepEqual(
    openList.diaries.map((item) => item.id).sort(),
    [primary.id, other.id].sort(),
  );
  const ownList = (await (await lists(owner)).json()) as { diaries: Diary[] };
  assert.deepEqual(
    ownList.diaries.map((item) => item.id).sort(),
    [primary.id, other.id, hidden.id].sort(),
  );
});

test("attachments validate magic, require diary authorization and are removed from R2 on purge", async () => {
  const entry = await create("invite");
  const other = await create("invite", "Another diary");
  assert.equal((await upload(entry.id, new Uint8Array([1, 2, 3]))).status, 400);
  assert.equal(
    (await upload(entry.id, new Uint8Array(10 * 1024 * 1024 + 1))).status,
    413,
  );
  const response = await upload(entry.id);
  assert.equal(response.status, 201);
  const media = (await response.json()) as DiaryMedia;
  assert.equal((await request(media.url.slice(4))).status, 401);
  assert.equal(
    (await request(media.url.slice(4), { cookie: owner })).status,
    200,
  );
  assert.equal(
    (
      await request(collection + "/" + entry.id, {
        cookie: owner,
        method: "PUT",
        data: {
          ...fields,
          visibility: "invite",
          body: "![](" + media.url + ")",
        },
      })
    ).status,
    200,
  );
  const shareMedia = share + "/media/" + media.id;
  const guest = await unlock(
    (await invite({ scope: "selected", diary_ids: [entry.id] })).token,
  );
  const outsider = await unlock(
    (await invite({ scope: "selected", diary_ids: [other.id] })).token,
  );
  const body = (await (await read(entry.id, guest)).json()) as Diary;
  assert.ok(body.body.includes("/api" + shareMedia));
  assert.equal((await request(shareMedia)).status, 403);
  assert.equal((await request(shareMedia, { cookie: outsider })).status, 403);
  const publicResponse = await request(shareMedia, { cookie: guest });
  assert.equal(publicResponse.status, 200);
  assert.equal(
    publicResponse.headers.get("Cache-Control"),
    "private, no-store",
  );
  assert.deepEqual(new Uint8Array(await publicResponse.arrayBuffer()), jpg);
  assert.equal(
    (
      await request(collection + "/" + entry.id, {
        method: "DELETE",
        cookie: owner,
      })
    ).status,
    204,
  );
  assert.equal((await request(shareMedia, { cookie: guest })).status, 403);
  assert.equal(
    (
      await request(collection + "/" + entry.id + "?permanent=1", {
        method: "DELETE",
        cookie: owner,
      })
    ).status,
    204,
  );
  const bucket = await mf.getR2Bucket("MEDIA");
  assert.equal(await bucket.get("diary/" + media.id), null);
});

test("distinct devices and IPs are counted and audit rows include the visit context", async () => {
  const entry = await create("invite");
  const sharing = await invite();
  const cookie = await unlock(sharing.token);
  assert.equal(
    (
      await request(share + "/unlock", {
        method: "POST",
        data: { token: "wrong" },
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await request(share + "/list", {
        cookie,
        headers: { "CF-Connecting-IP": "198.51.100.1", "User-Agent": iphone },
      })
    ).status,
    200,
  );
  assert.equal(
    (
      await request(share + "/entry/" + entry.id, {
        cookie,
        cf: { country: "CN", region: "Shanghai", city: "Shanghai" },
        headers: {
          "CF-Connecting-IP": "198.51.100.2",
          "User-Agent": windows,
          Referer: origin + "/diary?k=" + sharing.token,
        },
      })
    ).status,
    200,
  );
  const all = (await (
    await request("/diary-views", { cookie: owner })
  ).json()) as DiaryView[];
  assert.deepEqual(all.map((row) => row.action).sort(), [
    "denied",
    "list",
    "read",
  ]);
  const query =
    "?invite_id=" + sharing.id + "&diary_id=" + entry.id + "&limit=1";
  const [log] = (await (
    await request("/diary-views" + query, { cookie: owner })
  ).json()) as DiaryView[];
  assert.equal(log.viewer_label, "小明");
  assert.equal(log.diary_title, fields.title);
  assert.equal(log.device, "Windows · Chrome");
  assert.equal(log.ip, "198.51.100.2");
  assert.equal(log.country, "CN");
  assert.equal(log.region, "Shanghai");
  assert.equal(log.city, "Shanghai");
  assert.equal(log.referer, origin + "/diary");
  const [stats] = (await (
    await request("/diary-invites", { cookie: owner })
  ).json()) as DiaryInvite[];
  assert.equal(stats.unique_ips, 2);
  assert.equal(stats.unique_devices, 2);
  assert.equal(stats.view_count, 1);
  assert.ok(stats.last_used);
});

test("concurrent reads spend at most one last view and revocation takes effect on existing cookies", async () => {
  const entry = await create("invite");
  const media = (await (await upload(entry.id)).json()) as DiaryMedia;
  const sharing = await invite({ max_views: 1 });
  const browsers = [await unlock(sharing.token), await unlock(sharing.token)];
  assert.equal((await lists(browsers[0])).status, 200);
  assert.equal((await lists(browsers[1])).status, 200);
  const reads = await Promise.all(
    browsers.map((cookie) => read(entry.id, cookie)),
  );
  assert.deepEqual(reads.map((result) => result.status).sort(), [200, 403]);
  const stats = (await (
    await request("/diary-invites", { cookie: owner })
  ).json()) as DiaryInvite[];
  assert.equal(stats[0].view_count, 1);
  assert.equal(stats[0].status, "exhausted");
  assert.equal(
    (
      await request(share + "/unlock", {
        method: "POST",
        data: { token: sharing.token },
      })
    ).status,
    403,
  );
  const shareMedia = share + "/media/" + media.id;
  const winningCookie = browsers[reads.findIndex((result) => result.ok)];
  const failedCookie = browsers[reads.findIndex((result) => !result.ok)];
  assert.equal(
    (await request(shareMedia, { cookie: winningCookie })).status,
    200,
  );
  assert.equal(
    (await request(shareMedia, { cookie: failedCookie })).status,
    403,
  );

  const openInvite = await invite();
  const active = await unlock(openInvite.token);
  const change = (revoked: boolean) =>
    request("/diary-invites/" + openInvite.id, {
      cookie: owner,
      method: "PATCH",
      data: { revoked },
    });
  assert.equal((await change(true)).status, 204);
  assert.equal(
    (
      await request("/diary-invites/" + sharing.id, {
        cookie: owner,
        method: "PATCH",
        data: { revoked: true },
      })
    ).status,
    204,
  );
  assert.equal((await read(entry.id, active)).status, 403);
  assert.equal(
    (await request(shareMedia, { cookie: winningCookie })).status,
    403,
  );
  assert.equal((await change(false)).status, 204);
  assert.equal((await read(entry.id, active)).status, 200);
  assert.equal(
    (
      await request("/diary-invites/" + openInvite.id, {
        cookie: owner,
        method: "DELETE",
      })
    ).status,
    204,
  );
  assert.equal((await read(entry.id, active)).status, 401);
  const historical = (await (
    await request("/diary-views?invite_id=" + openInvite.id, { cookie: owner })
  ).json()) as DiaryView[];
  assert.deepEqual(historical.map((item) => item.action).sort(), [
    "denied",
    "read",
  ]);
});

test("expiration applies to an already unlocked browser", async () => {
  const entry = await create("invite");
  const sharing = await invite({
    expires_at: new Date(Date.now() + 60_000).toISOString(),
  });
  const cookie = await unlock(sharing.token);
  await db
    .prepare("UPDATE diary_invites SET expires_at=? WHERE id=?")
    .bind("2000-01-01T00:00:00.000Z", sharing.id)
    .run();
  assert.equal((await lists(cookie)).status, 403);
  assert.equal((await read(entry.id, cookie)).status, 403);
  assert.equal(
    (
      await request(share + "/unlock", {
        method: "POST",
        data: { token: sharing.token },
      })
    ).status,
    403,
  );
});

test("expired and exhausted invites can be restored by updating expires_at and max_views", async () => {
  const entry = await create("invite");
  const sharing = await invite({
    expires_at: new Date(Date.now() + 60_000).toISOString(),
    max_views: 1,
  });
  const cookie = await unlock(sharing.token);
  assert.equal((await read(entry.id, cookie)).status, 200);
  assert.equal((await read(entry.id, cookie)).status, 403);

  await db
    .prepare("UPDATE diary_invites SET expires_at=? WHERE id=?")
    .bind("2000-01-01T00:00:00.000Z", sharing.id)
    .run();

  const patch = (data: unknown) =>
    request("/diary-invites/" + sharing.id, {
      cookie: owner,
      method: "PATCH",
      data,
    });

  // Invalid payloads are rejected.
  assert.equal((await patch({})).status, 400);
  assert.equal(
    (await patch({ expires_at: "2000-01-01T00:00:00.000Z" })).status,
    400,
  );
  assert.equal((await patch({ max_views: 0 })).status, 400);
  assert.equal((await patch({ max_views: "2" })).status, 400);

  // Extending expiration alone leaves it exhausted until max_views is raised.
  const future = new Date(Date.now() + 86_400_000).toISOString();
  assert.equal((await patch({ expires_at: future })).status, 204);
  let [row] = (await (
    await request("/diary-invites", { cookie: owner })
  ).json()) as DiaryInvite[];
  assert.equal(row.expires_at, future);
  assert.equal(row.status, "exhausted");

  // Raising max_views restores access for the original token.
  assert.equal((await patch({ max_views: 2 })).status, 204);
  [row] = (await (
    await request("/diary-invites", { cookie: owner })
  ).json()) as DiaryInvite[];
  assert.equal(row.status, "active");
  assert.equal((await read(entry.id, await unlock(sharing.token))).status, 200);

  // Clearing both limits makes it permanent and unlimited.
  assert.equal(
    (await patch({ expires_at: null, max_views: null })).status,
    204,
  );
  [row] = (await (
    await request("/diary-invites", { cookie: owner })
  ).json()) as DiaryInvite[];
  assert.equal(row.expires_at, null);
  assert.equal(row.max_views, null);
  assert.equal(row.status, "active");
  assert.equal((await read(entry.id, await unlock(sharing.token))).status, 200);
});

test("visitor access failures return specific reasons instead of generic errors", async () => {
  const shared = await create("invite", "Shared diary");
  const other = await create("invite", "Other diary");
  const ownerOnly = await create("owner", "Owner diary");
  const archived = await create("invite", "Archived diary");
  assert.equal(
    (
      await request(collection + "/" + archived.id, {
        cookie: owner,
        method: "DELETE",
      })
    ).status,
    204,
  );

  const errorOf = async (response: { json(): Promise<unknown> }) => {
    const body = (await response.json()) as { error: string };
    return body.error;
  };

  // Unlock failures: empty, malformed, nonexistent
  assert.equal(
    await errorOf(
      await request(share + "/unlock", { method: "POST", data: { token: "" } }),
    ),
    "请输入邀请码。",
  );
  assert.equal(
    await errorOf(
      await request(share + "/unlock", {
        method: "POST",
        data: { token: "short" },
      }),
    ),
    "邀请码格式不正确，请确认是否完整复制。",
  );
  assert.equal(
    await errorOf(
      await request(share + "/unlock", {
        method: "POST",
        data: { token: "A".repeat(32) },
      }),
    ),
    "邀请码不存在或已被删除，请确认是否输入正确。",
  );

  // Scoped invite entry denial reasons
  const scoped = await invite({ scope: "selected", diary_ids: [shared.id] });
  const scopedCookie = await unlock(scoped.token);
  assert.equal(
    await errorOf(await read(archived.id, scopedCookie)),
    "这篇日记不存在或已被主人移入回收站。",
  );
  assert.equal(
    await errorOf(await read(ownerOnly.id, scopedCookie)),
    "这篇日记目前仅主人可见，暂不对访客开放。",
  );
  assert.equal(
    await errorOf(await read(other.id, scopedCookie)),
    "此邀请未包含这篇日记的阅读权限。",
  );

  // Revoked invite
  assert.equal(
    (
      await request("/diary-invites/" + scoped.id, {
        cookie: owner,
        method: "PATCH",
        data: { revoked: true },
      })
    ).status,
    204,
  );
  assert.equal(
    await errorOf(
      await request(share + "/unlock", {
        method: "POST",
        data: { token: scoped.token },
      }),
    ),
    "此邀请已被主人吊销，无法继续访问。",
  );
  assert.equal(
    await errorOf(await lists(scopedCookie)),
    "此邀请已被主人吊销，无法继续访问。",
  );

  // Expired invite
  const expiring = await invite({
    expires_at: new Date(Date.now() + 60_000).toISOString(),
  });
  const expiringCookie = await unlock(expiring.token);
  await db
    .prepare("UPDATE diary_invites SET expires_at=? WHERE id=?")
    .bind("2000-01-01T00:00:00.000Z", expiring.id)
    .run();
  assert.equal(
    await errorOf(
      await request(share + "/unlock", {
        method: "POST",
        data: { token: expiring.token },
      }),
    ),
    "此邀请已过期，请联系主人延长有效期。",
  );
  assert.equal(
    await errorOf(await read(shared.id, expiringCookie)),
    "此邀请已过期，请联系主人延长有效期。",
  );

  // Exhausted invite
  const limited = await invite({ max_views: 1 });
  const limitedCookie = await unlock(limited.token);
  assert.equal((await read(shared.id, limitedCookie)).status, 200);
  assert.equal(
    await errorOf(
      await request(share + "/unlock", {
        method: "POST",
        data: { token: limited.token },
      }),
    ),
    "此邀请的查看次数已用完，请联系主人增加次数或重新邀请。",
  );
  assert.equal(
    await errorOf(await read(shared.id, limitedCookie)),
    "此邀请的查看次数已用完，请联系主人增加次数或重新邀请。",
  );

  // Deleted invite with existing cookie
  assert.equal(
    (
      await request("/diary-invites/" + limited.id, {
        cookie: owner,
        method: "DELETE",
      })
    ).status,
    204,
  );
  assert.equal(
    await errorOf(await read(shared.id, limitedCookie)),
    "此邀请已被删除或已失效，请重新输入邀请码。",
  );
});
