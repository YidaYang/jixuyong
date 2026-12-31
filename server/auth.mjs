import { randomBytes, scrypt, timingSafeEqual, createHash } from "node:crypto";
import { promisify } from "node:util";
import { hashPassword } from "./db.mjs";
const derive = promisify(scrypt);
export class AppError extends Error {
  constructor(message, status = 400, code = "INVALID_REQUEST") {
    super(message);
    this.status = status;
    this.code = code;
  }
}
export function requireRole(user, ...roles) {
  if (!user) throw new AppError("请先登录", 401, "UNAUTHENTICATED");
  if (!user.enabled) throw new AppError("账号已停用", 403);
  if (!roles.includes(user.role))
    throw new AppError("当前账号没有此操作权限", 403, "FORBIDDEN");
}
export function publicUser(user) {
  if (!user) return null;
  const { password, ...safe } = user;
  return safe;
}
export const tokenHash = (token) =>
  createHash("sha256").update(token).digest("hex");
export async function authenticate(db, token, now) {
  if (!token) return null;
  return db.get(
    "SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND s.expires_at>? AND u.enabled=1",
    [tokenHash(token), now],
  );
}
export async function verifyPassword(user, password) {
  const [salt, stored] = (
    user?.password || "00000000000000000000000000000000:" + "00".repeat(64)
  ).split(":");
  const actual = await derive(String(password || ""), salt, 64);
  return !!user && timingSafeEqual(Buffer.from(stored, "hex"), actual);
}
export async function issueSession(db, user, now) {
  const token = randomBytes(32).toString("hex");
  await db.run("INSERT INTO sessions(token,user_id,expires_at) VALUES(?,?,?)", [
    tokenHash(token),
    user.id,
    new Date(Date.parse(now) + 12 * 3600000).toISOString(),
  ]);
  return { token, user: publicUser(user) };
}
export async function login(db, input, now) {
  const user = await db.get("SELECT * FROM users WHERE username=?", [
    String(input.username || ""),
  ]);
  if (!(await verifyPassword(user, input.password)))
    throw new AppError("账号或密码不正确", 401);
  // 自助注册的账号要先通过学校核验：待核验和未通过的申请都不能登录，并说明原因。
  if (user.role === "member" && !user.approved) {
    if (user.enabled)
      throw new AppError(
        "注册申请已提交，正在等待学校核验，通过后就能登录",
        403,
      );
    const rejected = await db.get(
      "SELECT detail FROM events WHERE entity='user' AND entity_id=? AND action='registration_rejected' ORDER BY id DESC LIMIT 1",
      [user.id],
    );
    throw new AppError(
      `注册申请没有通过学校核验${rejected?.detail ? "：" + rejected.detail : ""}。核对信息后可以换一个账号名重新申请`,
      403,
    );
  }
  if (!user.enabled) throw new AppError("账号已停用", 403);
  const result = await issueSession(db, user, now);
  await db.run(
    "INSERT INTO events(actor_id,entity,entity_id,action,detail,created_at) VALUES(?,?,?,?,?,?)",
    [user.id, "user", user.id, "login", "登录成功", now],
  );
  return result;
}
export async function register(db, input, now, { approved = true } = {}) {
  const username = String(input.username || "").trim(),
    password = String(input.password || ""),
    name = String(input.name || "").trim();
  if (!/^[A-Za-z0-9_]{4,30}$/.test(username))
    throw new AppError("账号须为 4–30 位字母、数字或下划线");
  if (password.length < 10 || password.length > 128)
    throw new AppError("密码长度须为 10–128 位");
  if (!name || name.length > 40) throw new AppError("请填写 1–40 字姓名");
  if (await db.get("SELECT id FROM users WHERE username=?", [username]))
    throw new AppError("该账号已存在", 409);
  const campus = ["四平路校区", "嘉定校区", "沪西校区", "沪北校区"].includes(
    input.campus,
  )
    ? input.campus
    : "四平路校区";
  const { id } = await db.run(
    "INSERT INTO users(username,password,name,role,campus,contact,approved,created_at) VALUES(?,?,?,?,?,?,?,?)",
    [
      username,
      await hashPassword(password),
      name,
      "member",
      campus,
      String(input.contact || "").slice(0, 100),
      approved ? 1 : 0,
      now,
    ],
  );
  return publicUser(await db.get("SELECT * FROM users WHERE id=?", [id]));
}
