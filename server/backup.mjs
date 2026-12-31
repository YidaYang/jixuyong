import {
  mkdir,
  readFile,
  writeFile,
  copyFile,
  rename,
  rm,
} from "node:fs/promises";
import { resolve, join, sep } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { openDatabase } from "./db.mjs";

const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const schemaBeforeNotifications =
  "2ac4ba8acf17d1140cff60c566557e2c05125fb71bbd9b79056ba571c269a816";
// 加入地图坐标和行程位置之前的结构：只是少了可空的列和一张位置表，可以直接恢复。
const schemaBeforeMap =
  "4dc5d69a8f63725796387bbe34a49beb678bf8643a60f75b7a31da81029ab6dc";
// 旧结构的备份里没有的表，恢复后由应用初始化。
const olderSchemas = {
  [schemaBeforeNotifications]: ["notifications", "collector_positions"],
  [schemaBeforeMap]: ["collector_positions"],
};
const schemaHash = async () =>
  sha(
    (await readFile(new URL("./schema.sql", import.meta.url), "utf8"))
      .replaceAll("\r\n", "\n")
      .trim(),
  );
export async function columns(db, table) {
  if (!/^[a-z_]+$/.test(table)) throw new Error("表名非法");
  return (
    await db.all(
      "SELECT COLUMN_NAME AS name,EXTRA AS extra FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? ORDER BY ORDINAL_POSITION",
      [table],
    )
  )
    .filter((c) => !c.extra.includes("GENERATED"))
    .map((c) => c.name);
}
export async function tables() {
  return [
    ...(
      await readFile(new URL("./schema.sql", import.meta.url), "utf8")
    ).matchAll(/CREATE TABLE IF NOT EXISTS ([a-z_]+)/g),
  ].map((m) => m[1]);
}
export async function insertRows(db, table, rows) {
  const allowed = await columns(db, table);
  for (const row of rows) {
    const keys = Object.keys(row).filter((k) => allowed.includes(k));
    if (!keys.length || keys.length !== Object.keys(row).length)
      throw new Error("备份列与当前结构不符：" + table);
    await db.run(
      `INSERT INTO \`${table}\` (${keys.map((k) => "`" + k + "`").join(",")}) VALUES(${keys.map(() => "?").join(",")})`,
      keys.map((k) => row[k]),
    );
  }
}
export async function assertEmpty(db) {
  for (const table of await tables())
    if (
      table !== "schema_migrations" &&
      (await db.get(`SELECT COUNT(*) AS n FROM \`${table}\``)).n
    )
      throw new Error("目标库必须为空，已有记录：" + table);
}
function safeFile(name) {
  if (
    !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(name)
  )
    throw new Error("备份文件名无效");
  return name;
}
export async function backupDatabase({
  db,
  uploadsDirectory = "./data/uploads",
  destination = "./data/backups",
}) {
  const root = resolve(destination),
    id = new Date().toISOString().replaceAll(/[:.]/g, "-") + "_" + randomUUID();
  const staging = join(root, ".pending_" + id),
    target = join(root, id);
  await mkdir(join(staging, "files"), { recursive: true });
  try {
    const manifest = {
      format: "jixuyong-backup-v1",
      schema: await schemaHash(),
      createdAt: new Date().toISOString(),
      tables: {},
      files: [],
    };
    // InnoDB repeatable-read transaction captures metadata and rows from one snapshot.
    await db.tx(async () => {
      for (const table of await tables()) {
        const names = await columns(db, table);
        manifest.tables[table] = await db.all(
          `SELECT ${names.map((k) => "`" + k + "`").join(",")} FROM \`${table}\``,
        );
      }
      for (const file of manifest.tables.files) {
        const name = safeFile(file.path),
          bytes = await readFile(join(resolve(uploadsDirectory), name));
        if (bytes.length !== file.size)
          throw new Error("上传文件大小不符：" + file.id);
        await copyFile(
          join(resolve(uploadsDirectory), name),
          join(staging, "files", name),
        );
        manifest.files.push({
          path: name,
          size: bytes.length,
          sha256: sha(bytes),
        });
      }
    });
    await writeFile(join(staging, "manifest.json"), JSON.stringify(manifest), {
      mode: 0o600,
    });
    await rename(staging, target);
    return {
      directory: target,
      createdAt: manifest.createdAt,
      files: manifest.files.length,
      tables: Object.fromEntries(
        Object.entries(manifest.tables).map(([k, v]) => [k, v.length]),
      ),
    };
  } catch (error) {
    if (staging.startsWith(root + sep))
      await rm(staging, { recursive: true, force: true });
    throw error;
  }
}
export async function restoreDatabase({
  databaseUrl,
  source,
  uploadsDirectory = "./data/uploads",
}) {
  const root = resolve(source),
    manifest = JSON.parse(await readFile(join(root, "manifest.json"), "utf8"));
  const absent = olderSchemas[manifest.schema];
  if (
    manifest.format !== "jixuyong-backup-v1" ||
    (!absent && manifest.schema !== (await schemaHash()))
  )
    throw new Error("备份格式或结构版本不匹配");
  // 旧结构里没有的表是可选的：备份里带了就恢复，没带就留给应用初始化。
  const expected = (await tables()).filter(
    (table) =>
      !absent?.includes(table) || Array.isArray(manifest.tables?.[table]),
  );
  if (
    expected.some((t) => !Array.isArray(manifest.tables[t])) ||
    Object.keys(manifest.tables).length !== expected.length
  )
    throw new Error("备份缺少数据表");
  const db = await openDatabase(databaseUrl),
    written = [];
  try {
    await assertEmpty(db);
    if (manifest.files.length !== manifest.tables.files.length)
      throw new Error("备份文件清单不完整");
    for (const f of manifest.files) {
      const name = safeFile(f.path),
        bytes = await readFile(join(root, "files", name));
      const record = manifest.tables.files.find((r) => r.path === name);
      if (
        !record ||
        record.size !== bytes.length ||
        bytes.length !== f.size ||
        sha(bytes) !== f.sha256
      )
        throw new Error("附件校验失败：" + name);
      const target = join(resolve(uploadsDirectory), name);
      await mkdir(resolve(uploadsDirectory), { recursive: true });
      await writeFile(target, bytes, { flag: "wx", mode: 0o600 });
      written.push(target);
    }
    await db.tx(async () => {
      for (const table of expected)
        if (table !== "schema_migrations")
          await insertRows(db, table, manifest.tables[table]);
    });
    return {
      tables: expected.length,
      files: written.length,
      createdAt: manifest.createdAt,
    };
  } catch (error) {
    for (const file of written) await rm(file, { force: true });
    throw error;
  } finally {
    await db.close();
  }
}
