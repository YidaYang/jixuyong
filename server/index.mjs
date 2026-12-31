import { createApp } from "./http.mjs";
import { backupDatabase } from "./backup.mjs";
import { seedDemoMap } from "./db.mjs";
import { mapSettings } from "./domain.mjs";
import { geocoderSettings } from "./places.mjs";
import { appendFile, mkdir, statfs } from "node:fs/promises";
import { loadLocalEnv } from "./env.mjs";
import { mailIncomplete, mailSettings } from "./mail.mjs";

// 项目根目录的 .env（如果有）先读进来；已有的环境变量优先。
loadLocalEnv();
const host = process.env.HOST || "127.0.0.1";
const port = Number(process.env.PORT || 3000);
const demo =
  process.env.DEMO_MODE === undefined
    ? process.env.NODE_ENV !== "production"
    : process.env.DEMO_MODE === "1";
if (demo && !["localhost", "127.0.0.1", "::1"].includes(host))
  throw new Error(
    "演示账号仅允许本机访问。对外部署请关闭 DEMO_MODE 并设置 ADMIN_PASSWORD。",
  );
if (!demo && !process.env.DATABASE_URL)
  throw new Error("非演示环境必须显式配置 DATABASE_URL");
// 反向代理（如 Caddy）后面部署时设为代理层数，通常是 1。
const proxyHops = Number(process.env.TRUST_PROXY || 0);
if (!Number.isInteger(proxyHops) || proxyHops < 0 || proxyHops > 5)
  throw new Error("TRUST_PROXY 须为 0–5 的整数（反向代理层数）");
const app = await createApp({
  databaseUrl: process.env.DATABASE_URL,
  uploadsDirectory: process.env.UPLOADS_DIR || "./data/uploads",
  demo,
  adminPassword: process.env.ADMIN_PASSWORD,
  secureCookie: process.env.COOKIE_SECURE === "1",
  map: mapSettings(),
  geocoder: geocoderSettings(),
  trustProxy: proxyHops,
});
if (demo) await seedDemoMap(app.db);
await mkdir(app.files.root, { recursive: true });
const storage = await statfs(app.files.root);
if (Number(storage.bavail) * Number(storage.bsize) < 10 * 1024 ** 3) {
  await app.close();
  throw new Error("上传目录可用空间不足 10GB，请调整存储配置后启动");
}
const hours = Number(process.env.BACKUP_INTERVAL_HOURS || 24);
if (!Number.isFinite(hours) || hours <= 0 || hours > 504) {
  await app.close();
  throw new Error("BACKUP_INTERVAL_HOURS 须大于 0 且不超过 504 小时");
}
let backingUp = false;
const backupTimer = setInterval(async () => {
  if (backingUp) return;
  backingUp = true;
  try {
    const result = await backupDatabase({
      db: app.db,
      uploadsDirectory: app.files.root,
      destination: process.env.BACKUP_DIR,
    });
    console.log("定期备份完成：" + result.createdAt);
  } catch (error) {
    await mkdir("./data/logs", { recursive: true });
    await appendFile(
      "./data/logs/errors.jsonl",
      JSON.stringify({
        time: new Date().toISOString(),
        operation: "scheduled_backup",
        code: error.code || error.name,
      }) + "\n",
    );
    console.error("定期备份失败：" + (error.code || error.name));
  } finally {
    backingUp = false;
  }
}, hours * 3600000);
backupTimer.unref();
app.server.listen(port, host, () => {
  console.log(`济续用已启动 · http://${host}:${app.server.address().port}`);
  console.log(
    demo ? "课程演示模式 · 示例数据不代表真实业务记录" : "非演示模式",
  );
  const mail = mailSettings();
  console.log(
    mail
      ? `注册方式：邮箱验证码（发件邮箱 ${mail.from}）`
      : mailIncomplete()
        ? "注册方式：学校人工核验（发信邮箱还没有填授权码，运行 setup-mail.bat 填写）"
        : "注册方式：学校人工核验（没有配置发信邮箱）",
  );
});
app.server.on("error", (error) => {
  console.error(
    error.code === "EADDRINUSE"
      ? "端口已被占用，请设置 PORT 更换端口。"
      : error.code || error.name,
  );
  app.db.close();
  process.exitCode = 1;
});
for (const signal of ["SIGINT", "SIGTERM"])
  process.once(signal, () => {
    clearInterval(backupTimer);
    app.close().then(() => process.exit(0));
  });
