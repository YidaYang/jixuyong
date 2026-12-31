import mysql from "mysql2/promise";
import { spawn, spawnSync } from "node:child_process";
import { mkdir, readdir, readFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { LOCAL_DB_URL } from "../server/db.mjs";

const directory = resolve(".local/mysql");
const executable = process.env.MYSQLD_BIN || "mysqld";
try {
  const c = await mysql.createConnection(LOCAL_DB_URL);
  const [rows] = await c.query("SELECT @@server_uuid AS uuid");
  await c.end();
  const marker = await readFile(join(directory, "auto.cnf"), "utf8");
  const uuid = marker.match(/^server-uuid\s*=\s*([a-f0-9-]{36})\s*$/im)?.[1];
  // @@datadir may be misencoded for Chinese Windows paths; this UUID is ASCII.
  if (!uuid || rows[0].uuid.toLowerCase() !== uuid.toLowerCase())
    throw new Error("3317 端口是其他 MySQL 实例；未作任何修改");
  console.log("此项目的本地 MySQL 已在 127.0.0.1:3317 运行");
  process.exit(0);
} catch (error) {
  if (!["ECONNREFUSED", "ETIMEDOUT"].includes(error.code)) throw error;
}
await mkdir(directory, { recursive: true });
const fresh = (await readdir(directory)).length === 0;
if (fresh) {
  const init = spawnSync(
    executable,
    ["--no-defaults", "--initialize-insecure", "--datadir=" + directory],
    { stdio: "inherit", windowsHide: true },
  );
  if (init.error)
    throw new Error(
      "找不到 mysqld；安装 MySQL 8.4+ 并加入 PATH，或设置 MYSQLD_BIN",
    );
  if (init.status) throw new Error("初始化失败；保留目录供排查，未清空文件");
}
const child = spawn(
  executable,
  [
    "--no-defaults",
    "--no-monitor",
    "--datadir=" + directory,
    "--port=3317",
    "--bind-address=127.0.0.1",
    "--mysqlx=OFF",
    "--max-allowed-packet=96M",
  ],
  { stdio: "inherit", windowsHide: true },
);
let stopping = false;
for (const signal of ["SIGINT", "SIGTERM"])
  process.once(signal, () => {
    stopping = true;
    child.kill("SIGTERM");
  });
child.on("error", (error) => {
  console.error(error.message);
  process.exitCode = 1;
});
child.on("exit", (code) => {
  if (!stopping && code) process.exitCode = code;
});
let connected = false;
for (let i = 0; i < 120; i++) {
  try {
    const c = await mysql.createConnection(
      fresh ? { host: "127.0.0.1", port: 3317, user: "root" } : LOCAL_DB_URL,
    );
    if (fresh) {
      await c.query(
        "CREATE DATABASE IF NOT EXISTS jixuyong CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci",
      );
      await c.query(
        "CREATE USER 'jixuyong_local'@'localhost' IDENTIFIED BY 'JxyLocal2026!'",
      );
      await c.query("GRANT ALL ON jixuyong.* TO 'jixuyong_local'@'localhost'");
      await c.query(
        "GRANT ALL ON `jixuyong\\_%`.* TO 'jixuyong_local'@'localhost'",
      );
      await c.query("ALTER USER 'root'@'localhost' IDENTIFIED BY ?", [
        randomBytes(32).toString("hex"),
      ]);
    }
    await c.end();
    connected = true;
    break;
  } catch (error) {
    if (child.exitCode !== null) throw error;
    await delay(250);
  }
}
if (!connected) {
  child.kill();
  throw new Error("MySQL 未能就绪；保留数据，查看控制台错误");
}
console.log(
  "项目专用本地 MySQL 就绪：127.0.0.1:3317；另开终端 npm start。Ctrl+C 停止此实例。",
);
