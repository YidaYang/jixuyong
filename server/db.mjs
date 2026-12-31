import mysql from "mysql2/promise";
import { AsyncLocalStorage } from "node:async_hooks";
import { readFile } from "node:fs/promises";
import { randomBytes, scrypt } from "node:crypto";
import { promisify } from "node:util";

const derive = promisify(scrypt);
export const LOCAL_DB_URL =
  "mysql://jixuyong_local:JxyLocal2026!@127.0.0.1:3317/jixuyong";
export async function hashPassword(password) {
  const salt = randomBytes(16).toString("hex");
  return `${salt}:${(await derive(password, salt, 64)).toString("hex")}`;
}
export async function openDatabase(
  url = process.env.DATABASE_URL || LOCAL_DB_URL,
) {
  const address = new URL(url);
  if (address.protocol !== "mysql:")
    throw new Error("DATABASE_URL 必须是 MySQL 连接地址");
  const pool = mysql.createPool({
    host: address.hostname,
    port: Number(address.port || 3306),
    user: decodeURIComponent(address.username),
    password: decodeURIComponent(address.password),
    database: address.pathname.slice(1),
    connectionLimit: 20,
    waitForConnections: true,
    charset: "utf8mb4",
    dateStrings: true,
    decimalNumbers: true,
    supportBigNumbers: true,
    bigNumberStrings: false,
    multipleStatements: false,
  });
  const context = new AsyncLocalStorage();
  const db = {
    pool,
    url,
    async all(sql, args = []) {
      const [rows] = await (context.getStore() || pool).execute(sql, args);
      return rows;
    },
    async get(sql, args = []) {
      return (await db.all(sql, args))[0] || null;
    },
    async run(sql, args = []) {
      const result = await db.all(sql, args);
      return { id: Number(result.insertId || 0), changes: result.affectedRows };
    },
    async tx(fn) {
      if (context.getStore()) return fn();
      for (let attempt = 0; ; attempt++) {
        const connection = await pool.getConnection();
        try {
          await connection.beginTransaction();
          const result = await context.run(connection, fn);
          await connection.commit();
          return result;
        } catch (error) {
          await connection.rollback();
          if (
            !["ER_LOCK_DEADLOCK", "ER_LOCK_WAIT_TIMEOUT"].includes(
              error.code,
            ) ||
            attempt >= 2
          )
            throw error;
        } finally {
          connection.release();
        }
      }
    },
    async close() {
      await pool.end();
    },
  };
  await db.get("SELECT 1 AS ready");
  const schema = await readFile(
    new URL("./schema.sql", import.meta.url),
    "utf8",
  );
  for (const statement of schema
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean))
    await db.all(statement);
  // 版本 6：地图坐标与上门行程。旧库没有这些列，逐列补上；新库已由 schema.sql 建好。
  for (const [table, column, definition] of [
    ["collection_points", "lat", "DECIMAL(9,6) NULL"],
    ["collection_points", "lng", "DECIMAL(9,6) NULL"],
    ["donations", "lat", "DECIMAL(9,6) NULL"],
    ["donations", "lng", "DECIMAL(9,6) NULL"],
    ["donations", "departed_at", "VARCHAR(24) NULL"],
    ["donations", "arrived_at", "VARCHAR(24) NULL"],
    ["listings", "lat", "DECIMAL(9,6) NULL"],
    ["listings", "lng", "DECIMAL(9,6) NULL"],
  ])
    if (
      !(await db.get(
        "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? AND COLUMN_NAME=?",
        [table, column],
      ))
    )
      await db.all(
        `ALTER TABLE \`${table}\` ADD COLUMN \`${column}\` ${definition}`,
      );
  const appliedAt = new Date().toISOString();
  await db.run(
    "INSERT IGNORE INTO schema_migrations(version,applied_at) VALUES(?,?),(?,?),(?,?)",
    [4, appliedAt, 5, appliedAt, 6, appliedAt],
  );
  return db;
}
// 演示点位的坐标是大致位置（WGS-84），学校管理者可在“回收点”里拖动校正。
export const DEMO_POINTS = [
  ["校园公益服务站", "四平路校区", "大学生活动中心一层", 31.2826, 121.4982],
  ["图书馆南侧回收角", "四平路校区", "图书馆南门东侧雨棚下", 31.28485, 121.49945],
  ["西南宿舍区回收点", "四平路校区", "西南宿舍区自行车棚旁", 31.2809, 121.4942],
  ["嘉定校区公益回收点", "嘉定校区", "嘉定校区图书馆西侧连廊", 31.2865, 121.2093],
];
// 仅演示模式、且库里还只有最初那一个示例点位时执行一次：补坐标并加三个示例点位。
export async function seedDemoMap(db, now = new Date().toISOString()) {
  const points = await db.all(
    "SELECT id,name,lat,categories,staff_ids FROM collection_points ORDER BY id",
  );
  if (points.length !== 1 || points[0].name !== DEMO_POINTS[0][0]) return;
  const [first] = points;
  if (first.lat === null)
    await db.run("UPDATE collection_points SET lat=?,lng=? WHERE id=?", [
      ...DEMO_POINTS[0].slice(-2),
      first.id,
    ]);
  for (const [name, campus, location, lat, lng] of DEMO_POINTS.slice(1))
    await db.run(
      "INSERT INTO collection_points(name,campus,location,contact,hours,categories,staff_ids,enabled,lat,lng,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
      [
        name,
        campus,
        location,
        "站内工作人员",
        "09:00–18:00",
        first.categories,
        first.staff_ids,
        1,
        lat,
        lng,
        now,
      ],
    );
}
export async function seedDatabase(
  db,
  { demo = true, adminPassword, now = new Date().toISOString() } = {},
) {
  if ((await db.get("SELECT COUNT(*) AS n FROM users")).n) return;
  if (!demo && (!adminPassword || adminPassword.length < 12))
    throw new Error("首次非演示启动需要至少 12 位 ADMIN_PASSWORD");
  await db.tx(async () => {
    const add = async (username, name, role, password = "JxyDemo2026!") =>
      (
        await db.run(
          "INSERT INTO users(username,password,name,role,campus,approved,created_at) VALUES(?,?,?,?,?,?,?)",
          [
            username,
            await hashPassword(password),
            name,
            role,
            "四平路校区",
            1,
            now,
          ],
        )
      ).id;
    if (!demo) {
      await add("admin", "系统管理员", "admin", adminPassword);
      return;
    }
    for (const row of [
      ["student", "林同学", "member"],
      ["collector", "校园回收员", "collector"],
      ["partner", "同济公益服务站", "institution"],
      ["school", "学校管理者", "school"],
      ["admin", "系统管理员", "admin"],
      ["student2", "陈同学", "member"],
    ])
      await add(...row);
    const categories = JSON.stringify([
      "书籍教材",
      "学习用品",
      "生活用品",
      "衣物织品",
      "电子设备",
      "其他",
    ]);
    await db.run(
      "INSERT INTO institution_profiles(user_id,contact,categories,qualification,active) VALUES(?,?,?,?,?)",
      [3, "校内公益站", categories, "课堂演示机构资格材料", 1],
    );
    await db.run(
      "INSERT INTO collection_points(name,campus,location,contact,hours,categories,staff_ids,enabled,lat,lng,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
      [
        "校园公益服务站",
        "四平路校区",
        "大学生活动中心一层",
        "站内工作人员",
        "每日 09:00–18:00",
        categories,
        "[2]",
        1,
        ...DEMO_POINTS[0].slice(-2),
        now,
      ],
    );
    await db.run(
      "INSERT INTO ledger(user_id,delta,reason,source,created_at) VALUES(?,?,?,?,?),(?,?,?,?,?)",
      [
        1,
        120,
        "课堂演示初始积分",
        "demo:1",
        now,
        6,
        80,
        "课堂演示初始积分",
        "demo:6",
        now,
      ],
    );
    for (const [title, category, description, total, points] of [
      [
        "让知识，继续流动",
        "书籍教材",
        "课堂样例：内页完整的大学教材。",
        12,
        20,
      ],
      ["陪你再读一个学期", "学习用品", "课堂样例：可现场核验的台灯。", 4, 35],
      [
        "把日常，交给下一位",
        "生活用品",
        "课堂样例：已清洁的宿舍收纳用品。",
        8,
        15,
      ],
    ])
      await db.run(
        "INSERT INTO listings(publisher_id,title,category,description,total,available,points,campus,pickup,item_condition,pickup_start,pickup_end,status,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        [
          4,
          title,
          category,
          description,
          total,
          total,
          points,
          "四平路校区",
          "校园公益服务站",
          "功能完好，七至九成新",
          now,
          new Date(Date.parse(now) + 30 * 86400000).toISOString(),
          "approved",
          now,
        ],
      );
  });
}
