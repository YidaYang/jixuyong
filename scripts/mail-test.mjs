// 试发一封邮件，确认发信邮箱能用：node scripts/mail-test.mjs [收件地址]
// 不写收件地址时发给发件邮箱自己。发信邮箱用 node scripts/mail-setup.mjs 设置。
import { loadLocalEnv } from "../server/env.mjs";
import { createMailer, mailHint, mailSettings } from "../server/mail.mjs";

loadLocalEnv();
let settings;
try {
  settings = mailSettings();
} catch (error) {
  console.log("发信设置有误：" + error.message);
  process.exit(1);
}
if (!settings) {
  console.log("还没有设置发信邮箱。双击 setup-mail.bat（或运行 node scripts/mail-setup.mjs），按提示填写邮箱和授权码。");
  process.exit(1);
}
const to = process.argv[2] || settings.from;
console.log(`正在通过 ${settings.host}:${settings.port} 以 ${settings.from} 发信给 ${to} …`);
try {
  await createMailer(settings).send({
    to,
    subject: "济续用发信测试",
    text: "这是一封测试邮件。收到它说明济续用的发信邮箱已经配置好，注册时可以发送验证码了。",
  });
  console.log("发出去了。请到 " + to + " 的收件箱看一下（没有的话看垃圾邮件箱）。");
} catch (error) {
  console.log("没有发出去：" + (error.message || error.code || error));
  const hint = mailHint(error);
  if (hint) console.log(hint);
  process.exit(1);
}
