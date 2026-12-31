// 自助注册：只接受指定域名的校园邮箱，并且要核验身份。
// 配置了发信（SMTP_URL）：给邮箱发验证码，验证通过立即开通（mode = "code"）。
// 没有配置发信：填写学号/工号提交申请，由学校核验通过后才能登录（mode = "review"）。
import { createHash, randomInt, timingSafeEqual } from "node:crypto";
import { AppError } from "./auth.mjs";

export const EMAIL_ISSUER = "campus-email";
export const ID_ISSUER = "campus-id";
export function registrationSettings(env = process.env) {
  const domains = String(env.REGISTER_EMAIL_DOMAINS ?? "tongji.edu.cn")
    .split(",")
    .map((domain) => domain.trim().toLowerCase().replace(/^@/, ""))
    .filter(Boolean);
  for (const domain of domains)
    if (!/^([a-z0-9-]+\.)+[a-z]{2,}$/.test(domain))
      throw new Error("REGISTER_EMAIL_DOMAINS 须是用逗号分隔的邮箱域名");
  if (!domains.length) throw new Error("REGISTER_EMAIL_DOMAINS 不能为空");
  return { domains };
}
const CODE_TTL_MS = 10 * 60000,
  RESEND_MS = 60000,
  MAX_ATTEMPTS = 5;
export function createRegistration({
  db,
  mailer,
  clock = () => new Date(),
  demo = false,
  domains = ["tongji.edu.cn"],
}) {
  // 待验证的验证码只放在内存里：10 分钟有效，服务重启后重新获取即可。
  const pending = new Map();
  const digest = (email, code) => createHash("sha256").update(`${email}\n${code}`).digest();
  function email(value) {
    const address = String(value || "").trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9._%+-]{0,63}@([a-z0-9-]+\.)+[a-z]{2,}$/.test(address) || address.length > 160)
      throw new AppError("请填写有效的校园邮箱");
    if (!domains.includes(address.split("@")[1]))
      throw new AppError(`只接受 @${domains.join("、@")} 邮箱注册`);
    return address;
  }
  const used = async (issuer, subject) =>
    !!(await db.get(
      "SELECT user_id FROM external_identities WHERE issuer=? AND subject=?",
      [issuer, subject],
    ));
  const taken = (address) => used(EMAIL_ISSUER, address);
  // 学号或工号：只做格式检查，真实性由验证码或学校核验保证。
  function campusId(value) {
    const id = String(value || "").trim().toUpperCase();
    if (!/^[A-Z0-9]{5,12}$/.test(id))
      throw new AppError("请填写学号或工号（5–12 位数字或字母）");
    return id;
  }
  return {
    domains,
    mail: mailer.enabled,
    mode: mailer.enabled ? "code" : "review",
    email,
    // 注册资料里的身份信息：邮箱、学号/工号，都不能与已有账号重复。
    async identity(input) {
      const address = email(input.email),
        id = campusId(input.studentId);
      if (await taken(address))
        throw new AppError("这个邮箱已经注册或正在核验，请直接登录或等待结果", 409);
      if (await used(ID_ISSUER, id))
        throw new AppError("这个学号/工号已经注册或正在核验", 409);
      return { email: address, studentId: id };
    },
    async requestCode(input) {
      const address = email(input.email),
        time = clock().getTime(),
        last = pending.get(address);
      if (await taken(address)) throw new AppError("这个邮箱已经注册过，请直接登录", 409);
      if (last && time - last.sentAt < RESEND_MS)
        throw new AppError(
          `验证码刚发过，请 ${Math.ceil((RESEND_MS - (time - last.sentAt)) / 1000)} 秒后再试`,
          429,
        );
      if (!mailer.enabled)
        throw new AppError("本站注册由学校人工核验，不需要验证码，直接提交申请即可", 409);
      const code = String(randomInt(0, 1000000)).padStart(6, "0");
      pending.set(address, { hash: digest(address, code), expires: time + CODE_TTL_MS, attempts: 0, sentAt: time });
      if (pending.size > 5000)
        for (const [key, entry] of pending) if (entry.expires < time) pending.delete(key);
      try {
        await mailer.send({
          to: address,
          subject: `济续用注册验证码 ${code}`,
          text: `你正在注册济续用校园账号。\n\n验证码：${code}\n\n10 分钟内有效。如果不是你本人操作，忽略这封邮件即可。`,
        });
      } catch (error) {
        pending.delete(address);
        console.error("[mail]", error.message);
        throw new AppError("验证邮件没有发出去，请稍后再试", 502);
      }
      return { sent: true, expiresIn: CODE_TTL_MS / 1000 };
    },
    // 校验通过返回规范化后的邮箱；验证码在注册成功后才作废（consume）。
    async verify(input) {
      const address = email(input.email),
        code = String(input.code || "").replace(/\s+/g, ""),
        entry = pending.get(address);
      if (await taken(address)) throw new AppError("这个邮箱已经注册过，请直接登录", 409);
      if (!entry || entry.expires < clock().getTime()) {
        pending.delete(address);
        throw new AppError("验证码已过期或还没有获取，请重新获取验证码");
      }
      if (!/^\d{6}$/.test(code)) throw new AppError("请填写邮件里的 6 位验证码");
      if (++entry.attempts > MAX_ATTEMPTS) {
        pending.delete(address);
        throw new AppError("验证码输错次数过多，请重新获取验证码");
      }
      if (!timingSafeEqual(entry.hash, digest(address, code))) throw new AppError("验证码不正确");
      return address;
    },
    consume: (address) => pending.delete(address),
  };
}
