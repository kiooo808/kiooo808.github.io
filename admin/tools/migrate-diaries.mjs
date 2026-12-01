import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { parseArgs } from "node:util";
import { parse } from "yaml";

const admin = path.resolve(import.meta.dirname, "..");
const root = path.resolve(admin, "..");
const diaryDir = "source/_posts/diary";
const original = "source/_posts/日记/26-10-26 日记.md";
const imageUrl = "/images/uploads/0e3ea377-05a1-40b5-be5d-d983fca6d579.jpg";
const imagePath = "source" + imageUrl;
const sqlFile = path.join(admin, ".diary-migration.sql");
const wrangler = path.join(admin, "node_modules/wrangler/bin/wrangler.js");

function git(args, encoding) {
  return execFileSync("git", args, {
    cwd: root,
    encoding,
    maxBuffer: 20 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function runWrangler(args, step) {
  const result = spawnSync(process.execPath, [wrangler, ...args], {
    cwd: admin,
    env: { ...process.env, CI: "true", WRANGLER_SEND_METRICS: "false" },
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
    maxBuffer: 8 * 1024 * 1024,
  });
  if (result.status !== 0 || result.error)
    throw new Error(
      "Wrangler " + step + "失败（退出码 " + (result.status ?? "未知") + "）。",
    );
}

function stableUuid(key) {
  const bytes = createHash("sha256").update(key).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 15) | 128;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = bytes.toString("hex");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join("-");
}

function quote(value) {
  // Hex text literals round-trip Markdown through Wrangler's SQL file splitting,
  // including apostrophes, line endings, and Markdown containing SQL punctuation.
  return "CAST(X'" + Buffer.from(value, "utf8").toString("hex") + "' AS TEXT)";
}

function readDiary(sourcePath, source, assets) {
  const front = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)([\s\S]*)$/.exec(
    source.replace(/^\uFEFF/, ""),
  );
  if (!front) throw new Error("日记缺少 YAML 头部：" + sourcePath);
  let meta;
  try {
    meta = parse(front[1]);
  } catch {
    throw new Error("日记 YAML 头部无法解析：" + sourcePath);
  }
  if (
    !meta ||
    typeof meta.title !== "string" ||
    !meta.title.trim() ||
    typeof meta.date !== "string" ||
    !/^\d{4}-\d\d-\d\d(?:[ T]\d\d:\d\d(?::\d\d)?)?$/.test(meta.date)
  )
    throw new Error("日记标题或日期不完整：" + sourcePath);

  const id = stableUuid("diary:" + sourcePath);
  let body = front[2].replace(/^\r?\n/, "");
  if (body.includes(imageUrl)) {
    const idMedia = stableUuid("diary-media:" + sourcePath + ":" + imagePath);
    body = body
      .replaceAll("https://kiooo808.github.io" + imageUrl, imageUrl)
      .replaceAll(imageUrl, "/api/private-diaries/media/" + idMedia);
    assets.push({ id: idMedia, diaryId: id, sourcePath });
  }
  const tags = Array.isArray(meta.tags)
    ? meta.tags.map(String)
    : meta.tags
      ? [String(meta.tags)]
      : [];
  return {
    id,
    title: meta.title,
    body,
    date: meta.date.replace("T", " "),
    tags: JSON.stringify(tags),
    description: String(meta.description ?? ""),
    sourcePath,
  };
}

function main() {
  const { values } = parseArgs({
    options: {
      remote: { type: "boolean" },
      local: { type: "boolean" },
      "dry-run": { type: "boolean" },
      "from-ref": { type: "string" },
    },
  });
  if (values.remote && values.local)
    throw new Error("只能选择 --remote 或 --local。");
  const ref =
    values["from-ref"] === undefined
      ? null
      : git(
          [
            "rev-parse",
            "--verify",
            "--end-of-options",
            values["from-ref"] + "^{commit}",
          ],
          "utf8",
        ).trim();
  const paths = ref
    ? git(
        ["ls-tree", "-r", "-z", "--name-only", ref, "--", diaryDir, original],
        "utf8",
      ).split("\0")
    : [
        ...(fs.existsSync(path.join(root, diaryDir))
          ? fs
              .readdirSync(path.join(root, diaryDir))
              .map((name) => diaryDir + "/" + name)
          : []),
        ...(fs.existsSync(path.join(root, original)) ? [original] : []),
      ];
  const sources = paths
    .filter(
      (file) =>
        /^source\/_posts\/diary\/[^/]+\.md$/.test(file) || file === original,
    )
    .sort();
  if (!sources.length)
    throw new Error(
      "未找到待迁日记。公开文件已经移除时请指定删除前的 --from-ref。",
    );
  const get = (file) =>
    ref
      ? git(["cat-file", "blob", ref + ":" + file])
      : fs.readFileSync(path.join(root, file));
  const assets = [];
  const diaries = sources.map((file) =>
    readDiary(file, get(file).toString("utf8"), assets),
  );
  const image = assets.length ? get(imagePath) : null;
  if (
    image &&
    (image.length > 10 * 1024 * 1024 ||
      !image.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])))
  )
    throw new Error("待迁配图格式不正确或超过 10 MB。");
  const target = values.remote
    ? ["--remote", "--env", "production"]
    : ["--local"];
  const bucket = values.remote
    ? "myblog-studio-private"
    : "myblog-studio-local";
  const context =
    (values.remote ? "生产" : "本地") +
    (ref ? " · " + ref.slice(0, 12) : " · 工作区");
  if (values["dry-run"]) {
    console.log(
      "预检通过（" +
        context +
        "）。日记 " +
        diaries.length +
        " 篇，私密附件 " +
        assets.length +
        " 个。",
    );
    return;
  }

  if (!fs.existsSync(wrangler)) throw new Error("请先安装工作台依赖。");
  if (fs.existsSync(sqlFile))
    throw new Error("发现已有的迁移临时 SQL，请核对是否有其他迁移正在运行。");
  runWrangler(["d1", "migrations", "apply", "DB", ...target], "D1 表迁移");
  console.log("D1 表迁移已应用（" + context + "）。");

  const at = new Date().toISOString();
  const statements = diaries.map(
    (row) =>
      "INSERT INTO private_diaries(id,title,body,date,tags,description,visibility,source_key,created,updated) VALUES(" +
      [
        row.id,
        row.title,
        row.body,
        row.date,
        row.tags,
        row.description,
        "invite",
        row.sourcePath,
        at,
        at,
      ]
        .map(quote)
        .join(",") +
      ") ON CONFLICT(source_key) DO NOTHING;",
  );
  for (const asset of assets) {
    statements.push(
      "INSERT INTO diary_media(id,diary_id,name,type,size,created) " +
        "SELECT " +
        quote(asset.id) +
        ",id," +
        quote(path.posix.basename(imagePath)) +
        ",'image/jpeg'," +
        image.length +
        "," +
        quote(at) +
        " FROM private_diaries WHERE source_key=" +
        quote(asset.sourcePath) +
        " AND id=" +
        quote(asset.diaryId) +
        " AND instr(body," +
        quote("/api/private-diaries/media/" + asset.id) +
        ")>0 ON CONFLICT(id) DO NOTHING;",
    );
  }

  let temporaryMedia, fd;
  try {
    if (image) {
      temporaryMedia = fs.mkdtempSync(
        path.join(admin, ".diary-migration-media-"),
      );
      const file = path.join(temporaryMedia, "image.jpg");
      fs.writeFileSync(file, image, { mode: 0o600, flag: "wx" });
      for (const asset of assets) {
        runWrangler(
          [
            "r2",
            "object",
            "put",
            bucket + "/diary/" + asset.id,
            "--file",
            file,
            "--content-type",
            "image/jpeg",
            ...target,
          ],
          "私密附件上传",
        );
      }
    }

    fd = fs.openSync(sqlFile, "wx", 0o600);
    try {
      fs.writeFileSync(fd, statements.join("\n") + "\n");
    } finally {
      fs.closeSync(fd);
    }
    runWrangler(
      ["d1", "execute", "DB", ...target, "--file", sqlFile],
      "日记数据导入",
    );
  } finally {
    try {
      if (fd !== undefined) fs.rmSync(sqlFile, { force: true });
    } finally {
      if (temporaryMedia)
        fs.rmSync(path.join(temporaryMedia, "image.jpg"), { force: true });
      if (temporaryMedia) fs.rmdirSync(temporaryMedia);
    }
  }
  console.log(
    "导入完成（" +
      context +
      "）。处理日记 " +
      diaries.length +
      " 篇，私密附件 " +
      assets.length +
      " 个。",
  );
}

try {
  main();
} catch (error) {
  // Do not relay child-process SQL or diary content to the terminal.
  console.error(
    error?.status !== undefined
      ? "无法读取 Git 迁移源，请检查 --from-ref 与源文件。"
      : error.message,
  );
  process.exitCode = 1;
}
