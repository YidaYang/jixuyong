// 设置发信邮箱（注册验证码用）：node scripts/mail-setup.mjs
// 按提示输入邮箱地址和授权码，先试发一封，成功后才写进项目根目录的 .env。
// .env 只留在本机，不会被 Git 提交；授权码不会显示在别处，也不会上传。
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { LOCAL_ENV_FILE, parseEnv } from "../server/env.mjs";
import { createMailer, KNOWN_SMTP, mailHint, mailSettings } from "../server/mail.mjs";

const KEYS = ["SMTP_URL", "MAIL_FROM", "SMTP_PASSWORD"];
const file = process.env.JXY_ENV_FILE || LOCAL_ENV_FILE;
const input = createInterface({ input: process.stdin });
const lines = input[Symbol.asyncIterator]();
async function ask(question) {
  process.stdout.write(question);
  const { value, done } = await lines.next();
  if (done) {
    console.log("\n已取消，没有改动任何设置。");
    process.exit(1);
  }
  return String(value).trim();
}
const current = existsSync(file) ? readFileSync(file, "utf8") : "";
// 保留文件里的其他设置，只换掉发信这三项。
function save(values) {
  const kept = current
    .split(/\r?\n/)
    .filter((line) => !KEYS.some((key) => new RegExp(`^\\s*${key}\\s*=`).test(line)))
    .join("\r\n")
    .replace(/(\r\n)+$/, "");
  const block = Object.entries(values).map(([key, value]) => `${key}=${value}`);
  const head = kept || "# 济续用本机设置。这个文件只留在本机，不会被 Git 提交。";
  writeFileSync(file, [head, ...block, ""].join("\r\n"), "utf8");
}

console.log("设置济续用的发信邮箱（用来给注册的同学发验证码）\n");
const existing = parseEnv(current);
let ready = null;
try {
  ready = mailSettings(existing);
} catch {}
if (ready) {
  console.log(`当前发件邮箱：${ready.from}`);
  const choice = await ask("直接回车 = 重新设置；输入 off 回车 = 关闭发信，注册改回学校人工核验：");
  if (choice.toLowerCase() === "off") {
    save({});
    console.log("已关闭发信。重新运行 start.bat 后，注册改回学校人工核验。");
    process.exit(0);
  }
}
for (;;) {
  const address = (await ask("发件邮箱地址（例如 name@163.com）：")).toLowerCase();
  if (!/^[^\s<>@,;:]+@[^\s<>@,;:]+\.[^\s<>@,;:]+$/.test(address)) {
    console.log("这不像一个邮箱地址，请重新输入。\n");
    continue;
  }
  const domain = address.split("@")[1];
  let host = KNOWN_SMTP[domain],
    port = "465";
  if (!host) {
    host = await ask(`不认识 ${domain} 的发信服务器。请输入 SMTP 服务器地址（邮箱设置页里有）：`);
    port = (await ask("端口（直接回车用 465）：")) || "465";
    if (!/^[A-Za-z0-9.-]+$/.test(host) || !/^\d{2,5}$/.test(port)) {
      console.log("服务器地址或端口不对，请重新输入。\n");
      continue;
    }
  }
  const code = (await ask("授权码（在邮箱网页的 设置 → POP3/SMTP/IMAP 里开启服务后得到，不是登录密码）：")).replace(/\s+/g, "");
  if (!code) {
    console.log("授权码不能为空，请重新输入。\n");
    continue;
  }
  const values = {
    // 465/994 是一连上就加密的端口；其他端口先握手再升级加密。
    SMTP_URL: `${["465", "994"].includes(port) ? "smtps" : "smtp"}://${encodeURIComponent(address)}@${host}:${port}`,
    MAIL_FROM: address,
    SMTP_PASSWORD: code,
  };
  console.log(`\n正在通过 ${host}:${port} 给 ${address} 试发一封邮件…`);
  try {
    await createMailer(mailSettings(values)).send({
      to: address,
      subject: "济续用发信测试",
      text: "这是一封测试邮件。收到它说明济续用的发信邮箱已经配置好，注册时可以发送验证码了。",
    });
  } catch (error) {
    console.log("没有发出去：" + (error.message || error.code || error));
    const hint = mailHint(error);
    if (hint) console.log(hint);
    console.log("设置没有保存。\n");
    if ((await ask("直接回车 = 重新填写；输入 q 回车 = 退出：")).toLowerCase() === "q") process.exit(1);
    console.log("");
    continue;
  }
  save(values);
  console.log(
    [
      "发出去了，设置已保存。",
      `请到 ${address} 的收件箱确认收到“济续用发信测试”（没有的话看垃圾邮件箱）。`,
      "重新运行 start.bat 后，注册改为邮箱验证码，不再需要人工核验。",
      "以后想关闭：再运行一次本程序，输入 off。",
    ].join("\n"),
  );
  process.exit(0);
}
