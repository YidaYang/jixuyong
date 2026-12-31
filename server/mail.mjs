// 发信：只做注册验证码需要的最小 SMTP 客户端，不引入额外依赖。
// SMTP_URL 形如 smtps://账号:密码@smtp.example.edu:465（直接 TLS）
// 或 smtp://账号:密码@smtp.example.edu:587（先明文握手再 STARTTLS）。
// 密码（授权码）也可以不写在地址里，单独放在 SMTP_PASSWORD。写了账号却没有密码时视为还没配好，不发信。
import net from "node:net";
import tls from "node:tls";
import { hostname } from "node:os";
import { randomUUID } from "node:crypto";

export function mailSettings(env = process.env) {
  const raw = String(env.SMTP_URL || "").trim();
  if (!raw) return null;
  let address;
  try {
    address = new URL(raw);
  } catch {
    throw new Error("SMTP_URL 不是有效的地址");
  }
  if (!["smtps:", "smtp:"].includes(address.protocol))
    throw new Error("SMTP_URL 须以 smtps:// 或 smtp:// 开头");
  const secure = address.protocol === "smtps:",
    user = decodeURIComponent(address.username),
    pass = decodeURIComponent(address.password) || String(env.SMTP_PASSWORD || "").trim(),
    from = String(env.MAIL_FROM || user).trim();
  if (!/^[^\s<>@]+@[^\s<>@]+$/.test(from))
    throw new Error("MAIL_FROM（或 SMTP 账号）须是发件邮箱地址");
  if (user && !pass) return null;
  return {
    host: address.hostname,
    port: Number(address.port || (secure ? 465 : 587)),
    secure,
    user,
    pass,
    from,
    name: String(env.MAIL_FROM_NAME || "济续用").trim(),
  };
}
const encoded = (text) => `=?UTF-8?B?${Buffer.from(text, "utf8").toString("base64")}?=`;
const local = (host) => ["localhost", "127.0.0.1", "::1"].includes(host);
// 握手时报上的本机名只能是英文字母、数字、点和连字符；中文电脑名会被部分服务器拒绝。
const greeting = () => (/^[A-Za-z0-9][A-Za-z0-9.-]*$/.test(hostname()) ? hostname() : "localhost");
// 写了发件账号但还没有密码（授权码）。
export function mailIncomplete(env = process.env) {
  return Boolean(String(env.SMTP_URL || "").trim()) && mailSettings(env) === null;
}

// 把发信失败的原因换成能照着做的一句话；认不出来时返回空串。
export function mailHint(error) {
  const message = String(error?.message || "") + " " + String(error?.code || "");
  if (/登录时拒绝|535|authentication/i.test(message))
    return "授权码不对，或邮箱里的 SMTP 服务没有开启。注意要填授权码，不是邮箱登录密码。";
  if (/ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNREFUSED|ECONNRESET|EHOSTUNREACH|超时|断开/.test(message))
    return "连不上邮件服务器。检查网络，或确认服务器地址和端口。";
  if (/554|SPM|spam/i.test(message))
    return "邮件服务器把这封信当成了垃圾邮件。过几分钟再试。";
  return "";
}
// 常见邮箱的发信服务器（都用 465 端口直接加密）。
export const KNOWN_SMTP = {
  "163.com": "smtp.163.com",
  "126.com": "smtp.126.com",
  "yeah.net": "smtp.yeah.net",
  "qq.com": "smtp.qq.com",
  "foxmail.com": "smtp.qq.com",
  "sina.com": "smtp.sina.com",
  "aliyun.com": "smtp.aliyun.com",
};
// 逐条读取服务器答复：一条答复可能有多行，最后一行是“三位数字 + 空格”。
function reader(socket) {
  let buffer = "",
    waiting = null,
    failure = null;
  const flush = () => {
    if (!waiting) return;
    if (failure) return waiting.reject(failure);
    const lines = buffer.split("\r\n");
    for (let i = 0; i < lines.length - 1; i++)
      if (/^\d{3} /.test(lines[i])) {
        const reply = lines.slice(0, i + 1);
        buffer = lines.slice(i + 1).join("\r\n");
        const { resolve } = waiting;
        waiting = null;
        return resolve({ code: Number(reply[i].slice(0, 3)), lines: reply });
      }
  };
  socket.on("data", (chunk) => {
    buffer += chunk.toString("utf8");
    flush();
  });
  const fail = (error) => {
    failure ??= error instanceof Error ? error : new Error("邮件服务器断开了连接");
    flush();
  };
  socket.on("error", fail);
  socket.on("close", () => fail(new Error("邮件服务器断开了连接")));
  socket.on("timeout", () => fail(new Error("邮件服务器响应超时")));
  return () =>
    new Promise((resolve, reject) => {
      waiting = { resolve, reject };
      flush();
    });
}
export function createMailer(settings, { tlsOptions = {} } = {}) {
  if (!settings) return { enabled: false, send: async () => false };
  async function send({ to, subject, text }) {
    if (!/^[^\s<>@,;]+@[^\s<>@,;]+$/.test(to)) throw new Error("收件地址无效");
    let socket = await new Promise((resolve, reject) => {
      const options = { host: settings.host, port: settings.port };
      const s = settings.secure
        ? tls.connect({ ...options, servername: settings.host, ...tlsOptions }, () => resolve(s))
        : net.connect(options, () => resolve(s));
      s.once("error", reject);
      s.setTimeout(15000);
    });
    let read = reader(socket);
    const expect = async (codes, what) => {
      const reply = await read();
      if (!codes.includes(reply.code))
        throw new Error(`邮件服务器在${what}时拒绝：${reply.lines.at(-1)}`);
      return reply;
    };
    const say = (line) => socket.write(line + "\r\n");
    try {
      await expect([220], "连接");
      say(`EHLO ${greeting()}`);
      let hello = await expect([250], "握手");
      if (!settings.secure) {
        if (hello.lines.some((line) => /STARTTLS/i.test(line))) {
          say("STARTTLS");
          await expect([220], "升级加密");
          socket.removeAllListeners("data");
          socket = await new Promise((resolve, reject) => {
            const s = tls.connect({ socket, servername: settings.host, ...tlsOptions }, () => resolve(s));
            s.once("error", reject);
            s.setTimeout(15000);
          });
          read = reader(socket);
          say(`EHLO ${greeting()}`);
          hello = await expect([250], "握手");
        } else if (settings.user && !local(settings.host))
          throw new Error("邮件服务器不支持加密，已停止发送以免明文传送密码");
      }
      if (settings.user) {
        if (hello.lines.some((line) => /AUTH[ =].*\bLOGIN\b/i.test(line))) {
          say("AUTH LOGIN");
          await expect([334], "登录");
          say(Buffer.from(settings.user).toString("base64"));
          await expect([334], "登录");
          say(Buffer.from(settings.pass).toString("base64"));
        } else
          say(`AUTH PLAIN ${Buffer.from(`\0${settings.user}\0${settings.pass}`).toString("base64")}`);
        await expect([235], "登录");
      }
      say(`MAIL FROM:<${settings.from}>`);
      await expect([250], "指定发件人");
      say(`RCPT TO:<${to}>`);
      await expect([250, 251], "指定收件人");
      say("DATA");
      await expect([354], "发送正文");
      const body = Buffer.from(text, "utf8").toString("base64").replace(/(.{76})/g, "$1\r\n");
      socket.write(
        [
          `From: ${encoded(settings.name)} <${settings.from}>`,
          `To: <${to}>`,
          `Subject: ${encoded(subject)}`,
          `Date: ${new Date().toUTCString().replace("GMT", "+0000")}`,
          `Message-ID: <${randomUUID()}@${settings.from.split("@")[1]}>`,
          "MIME-Version: 1.0",
          "Content-Type: text/plain; charset=utf-8",
          "Content-Transfer-Encoding: base64",
          "",
          body,
          ".",
          "",
        ].join("\r\n"),
      );
      await expect([250], "投递");
      // 邮件已经投递；礼貌地等服务器答复再断开，等不到也不算失败。
      say("QUIT");
      await Promise.race([
        read().catch(() => {}),
        new Promise((resolve) => setTimeout(resolve, 2000)),
      ]);
      return true;
    } finally {
      socket.end();
      socket.destroy();
    }
  }
  return { enabled: true, send };
}
