import test from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./helpers.mjs";
import { registrationSettings } from "../server/registration.mjs";

const profile = { username: "freshman01", password: "FreshPassword2026!", name: "新同学", studentId: "2330001" };
const post = (f, path, body, cookie) => f.request(path, "POST", body, cookie);
const login = (f, username, password = profile.password) => post(f, "/api/login", { username, password });

test("注册配置：默认只接受 tongji.edu.cn，可以配置多个域名", () => {
  assert.deepEqual(registrationSettings({}).domains, ["tongji.edu.cn"]);
  assert.deepEqual(
    registrationSettings({ REGISTER_EMAIL_DOMAINS: "@tongji.edu.cn, alumni.tongji.edu.cn" }).domains,
    ["tongji.edu.cn", "alumni.tongji.edu.cn"],
  );
  assert.throws(() => registrationSettings({ REGISTER_EMAIL_DOMAINS: "" }));
  assert.throws(() => registrationSettings({ REGISTER_EMAIL_DOMAINS: "not a domain" }));
});

test("没有发信服务：注册先提交申请，学校核验通过后才能登录", async (t) => {
  const f = await fixture(t);
  const health = await f.request("/api/health");
  assert.deepEqual(health.result.data.registration, { domains: ["tongji.edu.cn"], mail: false, mode: "review" });
  const email = "2330001@tongji.edu.cn";

  // 邮箱域名、学号/工号都要合规
  for (const bad of ["someone@gmail.com", "x@tongji.edu.cn.evil.com", "x@mail.tongji.edu.cn", "nobody", ""]) {
    const refused = await post(f, "/api/register", { ...profile, email: bad });
    assert.equal(refused.response.status, 400, bad);
  }
  for (const studentId of ["", "12", "学号2330001", "2330001; DROP"]) {
    const refused = await post(f, "/api/register", { ...profile, email, studentId });
    assert.equal(refused.response.status, 400, studentId);
  }
  assert.equal((await f.db.get("SELECT COUNT(*) AS n FROM users WHERE username=?", [profile.username])).n, 0);
  // 这种模式不发验证码
  assert.equal((await post(f, "/api/register/code", { email })).response.status, 409);

  const done = await post(f, "/api/register", { ...profile, role: "admin", email: " 2330001@Tongji.EDU.cn " });
  assert.equal(done.response.status, 201, done.result.error?.message);
  assert.equal(done.result.data.pending, true);
  assert.equal(done.result.data.role, "member");
  assert.equal(done.result.data.password, undefined);

  // 核验前不能登录，也不会拿到会话
  const waiting = await login(f, profile.username);
  assert.equal(waiting.response.status, 403);
  assert.match(waiting.result.error.message, /等待学校核验/);
  assert.equal(waiting.response.headers.get("set-cookie"), null);

  // 同一个邮箱或学号不能再申请
  assert.equal((await post(f, "/api/register", { ...profile, username: "freshman02", email, studentId: "2330002" })).response.status, 409);
  assert.equal((await post(f, "/api/register", { ...profile, username: "freshman02", email: "other@tongji.edu.cn" })).response.status, 409);

  // 只有学校和管理员能看到并处理申请
  const [student, school] = await Promise.all([f.auth("student"), f.auth("school")]);
  assert.equal((await f.request("/api/registrations", "GET", undefined, student)).response.status, 403);
  const queue = await f.request("/api/registrations", "GET", undefined, school);
  assert.deepEqual(
    queue.result.data.map((u) => [u.username, u.name, u.email, u.student_id]),
    [[profile.username, profile.name, email, profile.studentId]],
  );
  const id = queue.result.data[0].id;
  assert.equal((await post(f, `/api/registrations/${id}/review`, { approve: true }, student)).response.status, 403);
  const approved = await post(f, `/api/registrations/${id}/review`, { approve: true }, school);
  assert.equal(approved.response.status, 200, approved.result.error?.message);
  assert.equal((await post(f, `/api/registrations/${id}/review`, { approve: true }, school)).response.status, 409);
  assert.deepEqual((await f.request("/api/registrations", "GET", undefined, school)).result.data, []);

  const ok = await login(f, profile.username);
  assert.equal(ok.response.status, 200);
  assert.equal(ok.result.data.role, "member");
  const actions = (await f.db.all("SELECT action FROM events WHERE entity='user' AND entity_id=? ORDER BY id", [id])).map((e) => e.action);
  assert.deepEqual(actions, ["registration_requested", "registration_approved", "login"]);
});

test("学校不通过注册申请：说明原因，邮箱和学号释放后可以重新申请", async (t) => {
  const f = await fixture(t);
  const email = "2330005@tongji.edu.cn",
    applicant = { ...profile, username: "applicant1", studentId: "2330005", email };
  await post(f, "/api/register", applicant);
  const school = await f.auth("school");
  const [row] = (await f.request("/api/registrations", "GET", undefined, school)).result.data;
  assert.equal((await post(f, `/api/registrations/${row.id}/review`, { approve: false }, school)).response.status, 400);
  const rejected = await post(f, `/api/registrations/${row.id}/review`, { approve: false, reason: "学号与姓名对不上" }, school);
  assert.equal(rejected.response.status, 200, rejected.result.error?.message);
  const blocked = await login(f, "applicant1");
  assert.equal(blocked.response.status, 403);
  assert.match(blocked.result.error.message, /没有通过学校核验：学号与姓名对不上/);
  // 换一个账号名，用同样的邮箱和学号重新申请
  assert.equal((await post(f, "/api/register", applicant)).response.status, 409, "原账号名仍被占用");
  const again = await post(f, "/api/register", { ...applicant, username: "applicant2" });
  assert.equal(again.response.status, 201, again.result.error?.message);
  assert.equal((await f.request("/api/registrations", "GET", undefined, school)).result.data.length, 1);
  // 现有账号（管理员开通、演示账号）不受影响
  assert.equal((await login(f, "student", "JxyDemo2026!")).response.status, 200);
});

test("配置了发信服务：凭邮箱验证码注册，验证通过立即开通", async (t) => {
  const mails = [];
  const f = await fixture(t, {
    demo: false,
    adminPassword: "InitialStrongPassword2026!",
    mailer: { enabled: true, send: async (mail) => mails.push(mail) },
  });
  assert.deepEqual((await f.request("/api/health")).result.data.registration, { domains: ["tongji.edu.cn"], mail: true, mode: "code" });
  const email = "2330001@tongji.edu.cn";
  // 没有验证码不能注册
  assert.equal((await post(f, "/api/register", { ...profile, email })).response.status, 400);
  assert.equal((await post(f, "/api/register/code", { email: "someone@gmail.com" })).response.status, 400);
  assert.equal(mails.length, 0);
  const sent = await post(f, "/api/register/code", { email });
  assert.deepEqual(sent.result.data, { sent: true, expiresIn: 600 });
  assert.equal(mails[0].to, email);
  const code = /验证码：(\d{6})/.exec(mails[0].text)[1];
  assert.equal((await post(f, "/api/register/code", { email })).response.status, 429);
  const wrong = await post(f, "/api/register", { ...profile, email, code: code === "000000" ? "000001" : "000000" });
  assert.match(wrong.result.error.message, /验证码不正确/);
  assert.equal((await post(f, "/api/register", { ...profile, email: "other@tongji.edu.cn", code })).response.status, 400);
  const done = await post(f, "/api/register", { ...profile, role: "admin", email, code });
  assert.equal(done.response.status, 201, done.result.error?.message);
  assert.equal(done.result.data.pending, false);
  assert.equal(done.result.data.role, "member");
  assert.equal((await login(f, profile.username)).response.status, 200);
  // 验证码不能再用，同一个邮箱不能注册第二个账号
  assert.equal((await post(f, "/api/register", { ...profile, username: "freshman02", studentId: "2330002", email, code })).response.status, 409);
});

test("验证码 10 分钟过期，输错 5 次后作废；发信失败可以马上重试", async (t) => {
  const mails = [];
  let fail = false;
  const f = await fixture(t, {
    demo: false,
    adminPassword: "InitialStrongPassword2026!",
    mailer: { enabled: true, send: async (mail) => { if (fail) throw new Error("connection refused"); mails.push(mail); } },
  });
  const email = "2330002@tongji.edu.cn",
    who = { ...profile, studentId: "2330002", email };
  await post(f, "/api/register/code", { email });
  const code = /验证码：(\d{6})/.exec(mails[0].text)[1];
  f.advance(11 / 60);
  assert.match((await post(f, "/api/register", { ...who, code })).result.error.message, /过期/);
  await post(f, "/api/register/code", { email });
  const fresh = /验证码：(\d{6})/.exec(mails[1].text)[1],
    bad = fresh === "999999" ? "999998" : "999999";
  for (let i = 0; i < 5; i++)
    assert.match((await post(f, "/api/register", { ...who, code: bad })).result.error.message, /不正确/);
  assert.match((await post(f, "/api/register", { ...who, code: fresh })).result.error.message, /次数过多/);

  fail = true;
  assert.equal((await post(f, "/api/register/code", { email: "2330003@tongji.edu.cn" })).response.status, 502);
  fail = false;
  assert.equal((await post(f, "/api/register/code", { email: "2330003@tongji.edu.cn" })).response.status, 200);
});
