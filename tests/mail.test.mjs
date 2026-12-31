import test from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { createMailer, mailIncomplete, mailSettings } from "../server/mail.mjs";

// 一个只够测试用的假 SMTP 服务器：记录收到的命令和正文。
async function fakeSmtp(t, { rejectRcpt = false, auth = "LOGIN" } = {}) {
  const seen = { commands: [], data: "" };
  const server = net.createServer((socket) => {
    let inData = false,
      buffer = "";
    socket.write("220 fake ESMTP\r\n");
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      let index;
      while ((index = buffer.indexOf("\r\n")) >= 0) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        if (inData) {
          if (line === ".") {
            inData = false;
            socket.write("250 queued\r\n");
          } else seen.data += line + "\n";
          continue;
        }
        seen.commands.push(line);
        if (/^EHLO/.test(line)) socket.write(`250-fake\r\n250-AUTH ${auth}\r\n250 SIZE 1000000\r\n`);
        else if (line === "AUTH LOGIN") socket.write("334 VXNlcm5hbWU6\r\n");
        else if (/^AUTH PLAIN/.test(line)) socket.write("235 ok\r\n");
        else if (seen.commands.at(-2) === "AUTH LOGIN") socket.write("334 UGFzc3dvcmQ6\r\n");
        else if (seen.commands.at(-3) === "AUTH LOGIN") socket.write("235 ok\r\n");
        else if (/^MAIL FROM/.test(line)) socket.write("250 ok\r\n");
        else if (/^RCPT TO/.test(line)) socket.write(rejectRcpt ? "550 no such user\r\n" : "250 ok\r\n");
        else if (line === "DATA") {
          inData = true;
          socket.write("354 go ahead\r\n");
        } else if (line === "QUIT") socket.end("221 bye\r\n");
      }
    });
    socket.on("error", () => {});
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  return { seen, port: server.address().port };
}

test("发信配置：地址、端口与发件人", () => {
  assert.equal(mailSettings({}), null);
  const secure = mailSettings({ SMTP_URL: "smtps://a%40tongji.edu.cn:p%40ss@smtp.tongji.edu.cn" });
  assert.deepEqual(
    [secure.host, secure.port, secure.secure, secure.user, secure.pass, secure.from],
    ["smtp.tongji.edu.cn", 465, true, "a@tongji.edu.cn", "p@ss", "a@tongji.edu.cn"],
  );
  assert.equal(mailSettings({ SMTP_URL: "smtp://u:p@mail.test", MAIL_FROM: "noreply@mail.test" }).port, 587);
  assert.throws(() => mailSettings({ SMTP_URL: "http://mail.test" }), /smtps/);
  assert.throws(() => mailSettings({ SMTP_URL: "smtp://user:p@mail.test" }), /发件邮箱/);
  assert.equal(createMailer(null).enabled, false);
});

test("发信配置：授权码可以单独放在 SMTP_PASSWORD；有账号没密码时不发信", () => {
  const base = { SMTP_URL: "smtps://sender%40163.com@smtp.163.com:465", MAIL_FROM: "sender@163.com" };
  assert.equal(mailSettings(base), null);
  assert.equal(mailSettings({ ...base, SMTP_PASSWORD: "   " }), null);
  assert.equal(mailIncomplete(base), true);
  assert.equal(mailIncomplete({}), false);
  const ready = mailSettings({ ...base, SMTP_PASSWORD: " ABCDEFGHIJKLMNOP \r" });
  assert.deepEqual(
    [ready.host, ready.port, ready.secure, ready.user, ready.pass, ready.from],
    ["smtp.163.com", 465, true, "sender@163.com", "ABCDEFGHIJKLMNOP", "sender@163.com"],
  );
  assert.equal(mailIncomplete({ ...base, SMTP_PASSWORD: "x" }), false);
  // 地址里已经带密码时以地址为准；不需要登录的服务器照常可用。
  assert.equal(mailSettings({ SMTP_URL: "smtps://a%40b.test:inline@b.test", SMTP_PASSWORD: "other" }).pass, "inline");
  assert.equal(mailSettings({ SMTP_URL: "smtp://127.0.0.1:2525", MAIL_FROM: "a@b.test" }).user, "");
});

test("发信：完整走完一次 SMTP 会话，正文按 UTF-8 编码", async (t) => {
  for (const auth of ["LOGIN", "PLAIN"]) {
    const { seen, port } = await fakeSmtp(t, { auth });
    const mailer = createMailer(
      mailSettings({ SMTP_URL: `smtp://sender%40campus.test:secret@127.0.0.1:${port}` }),
    );
    assert.equal(
      await mailer.send({ to: "2330001@tongji.edu.cn", subject: "济续用注册验证码 123456", text: "验证码：123456\n10 分钟内有效。" }),
      true,
    );
    assert.ok(seen.commands.includes("MAIL FROM:<sender@campus.test>"));
    assert.ok(seen.commands.includes("RCPT TO:<2330001@tongji.edu.cn>"));
    assert.ok(seen.commands.some((line) => line.startsWith("AUTH " + auth)));
    assert.equal(seen.commands.at(-1), "QUIT");
    const [headers, body] = seen.data.split("\n\n");
    assert.match(headers, /^Subject: =\?UTF-8\?B\?/m);
    assert.match(headers, /^Content-Transfer-Encoding: base64$/m);
    assert.equal(Buffer.from(body.replace(/\s/g, ""), "base64").toString("utf8"), "验证码：123456\n10 分钟内有效。");
  }
});

test("发信：服务器拒绝收件人时报错；地址里夹带换行会被拒绝", async (t) => {
  const { port } = await fakeSmtp(t, { rejectRcpt: true });
  const mailer = createMailer(mailSettings({ SMTP_URL: `smtp://s%40c.test:x@127.0.0.1:${port}` }));
  await assert.rejects(() => mailer.send({ to: "nobody@tongji.edu.cn", subject: "x", text: "y" }), /指定收件人/);
  await assert.rejects(() => mailer.send({ to: "a@b.c\r\nRCPT TO:<evil@x.y>", subject: "x", text: "y" }), /收件地址无效/);
});
