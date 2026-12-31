import test from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { fixture, PNG, bytes } from "./helpers.mjs";

test("改约和取消通知按收件人隔离，交接待确认时只允许取消", async (t) => {
  const f = await fixture(t);
  const { s, users, request, auth, appointment } = f;
  const donation = await f.newDonation();
  const base = `/api/donations/${donation.id}`;
  await s.donationAction(users.student, donation.id, "book", appointment);
  await s.donationAction(users.school, donation.id, "assign", {
    collectorId: users.collector.id,
  });
  await s.donationAction(users.collector, donation.id, "claim");
  const [member, collector, outsider] = await Promise.all([
    auth("student"),
    auth("collector"),
    auth("student2"),
  ]);
  const get = async (path, cookie) => {
    const { response, result } = await request(path, "GET", undefined, cookie);
    assert.equal(response.status, 200, result.error?.message);
    return result.data;
  };
  const post = async (path, body, cookie, headers) => {
    const { response, result } = await request(
      path,
      "POST",
      body,
      cookie,
      headers,
    );
    assert.equal(response.status, 200, result.error?.message);
    return result.data;
  };
  const proposed = {
    ...appointment,
    appointment: new Date(
      Date.parse(appointment.appointment) + 3600000,
    ).toISOString(),
  };
  const retry = { "Idempotency-Key": "change-notice-retry" };
  await post(base + "/reschedule", proposed, member, retry);
  await post(base + "/reschedule", proposed, member, retry);
  const inbox = await get("/api/notifications", collector);
  assert.equal(inbox.unread, 1);
  assert.deepEqual(
    inbox.items.map((n) => n.action),
    ["change_requested"],
  );
  assert.equal(inbox.items[0].donation_id, donation.id);
  assert.equal((await get("/api/updates", collector)).unreadNotifications, 1);
  assert.equal((await get("/api/notifications", outsider)).unread, 0);
  const readPath = `/api/notifications/${inbox.items[0].id}/read`;
  assert.equal(
    (await request(readPath, "POST", {}, outsider)).response.status,
    404,
  );
  assert.equal(
    (await request(base, "GET", undefined, outsider)).response.status,
    404,
  );
  assert.equal((await post(readPath, {}, collector)).unread, 0);
  assert.equal((await post(readPath, {}, collector)).unread, 0);
  assert.ok(
    (await get(base, collector)).available_actions.includes("decide-change"),
  );
  assert.ok(
    !(await get(base, member)).available_actions.includes("reschedule"),
  );
  await post(base + "/decide-change", { accept: false }, collector);
  assert.equal((await get(base, member)).appointment, appointment.appointment);
  for (const cookie of [member, collector])
    assert.equal(
      (await get("/api/notifications", cookie)).items[0].action,
      "change_rejected",
    );
  await post(base + "/reschedule", proposed, collector);
  assert.equal(
    (await get("/api/notifications", member)).items[0].action,
    "change_requested",
  );
  await post(base + "/decide-change", { accept: true }, member);
  for (const cookie of [member, collector])
    assert.equal(
      (await get("/api/notifications", cookie)).items[0].action,
      "change_accepted",
    );
  assert.equal((await get(base, member)).appointment, proposed.appointment);
  await post(
    base + "/handover",
    { quantity: 2, weight: 1, photos: [PNG] },
    collector,
  );
  const detail = await get(base, member);
  assert.equal(detail.status, "awaiting_confirmation");
  assert.deepEqual(detail.available_actions, [
    "photos",
    "cancel",
    "confirm",
    "dispute",
  ]);
  assert.equal(
    (await request(base + "/reschedule", "POST", proposed, member)).response
      .status,
    409,
  );
  await post(base + "/cancel", { reason: "交接尚未确认" }, member);
  assert.equal(
    (await get("/api/notifications", collector)).items[0].action,
    "cancelled",
  );
  assert.equal((await get(base, collector)).status, "cancelled");
});

test("Express 页面、MySQL 健康检查、会话与服务端权限", async (t) => {
  const { request, auth } = await fixture(t);
  assert.equal((await request("/api/health")).result.data.database, "mysql");
  const page = await request("/");
  assert.equal(page.response.status, 200);
  assert.match(page.result, /济续用/);
  assert.match(
    page.response.headers.get("content-security-policy"),
    /frame-ancestors 'none'/,
  );
  assert.equal((await request("/api/bootstrap")).response.status, 401);
  const cookie = await auth();
  const boot = await request("/api/bootstrap", "GET", undefined, cookie);
  assert.equal(boot.result.data.user.password, undefined);
  assert.equal(
    (await request("/api/users", "GET", undefined, cookie)).response.status,
    403,
  );
  assert.equal((await request("/server/schema.sql")).response.status, 404);
});
test("同一浏览器的管理员和成员窗口独立登录、鉴权和退出", async (t) => {
  const { request, auth } = await fixture(t);
  const legacy = await auth("admin");
  const path = () => "/w/" + randomUUID().replaceAll("-", "") + "/api";
  const admin = path(),
    member = path();
  async function signIn(base, username) {
    const { response } = await request(
      base + "/login",
      "POST",
      {
        username,
        password: "JxyDemo2026!",
      },
      legacy,
    );
    assert.equal(response.status, 200);
    const cookie = response.headers.get("set-cookie");
    assert.ok(cookie.includes("Path=" + base + "/;"));
    assert.match(cookie, /HttpOnly; SameSite=Strict/);
    return legacy + "; " + cookie.split(";")[0];
  }
  const [a, b] = await Promise.all([
    signIn(admin, "admin"),
    signIn(member, "student"),
  ]);
  const get = (base, endpoint, cookie) =>
    request(base + endpoint, "GET", undefined, cookie);
  assert.equal(
    (await get(admin, "/bootstrap", a)).result.data.user.username,
    "admin",
  );
  assert.equal(
    (await get(member, "/bootstrap", b)).result.data.user.username,
    "student",
  );
  assert.equal((await get(admin, "/users", a)).response.status, 200);
  assert.equal((await get(member, "/users", b)).response.status, 403);
  assert.equal((await get(path(), "/bootstrap", legacy)).response.status, 401);
  const logout = await request(member + "/logout", "POST", {}, b);
  assert.equal(logout.response.status, 200);
  assert.ok(
    logout.response.headers
      .get("set-cookie")
      .includes("Path=" + member + "/; Max-Age=0"),
  );
  assert.equal((await get(member, "/bootstrap", b)).response.status, 401);
  assert.equal((await get(admin, "/users", a)).response.status, 200);
  assert.equal((await get("/api", "/users", legacy)).response.status, 200);
});
test("注册不能指定管理角色，资料更改不能提权，登录退出保留时间日志", async (t) => {
  const { request, auth, db } = await fixture(t);
  const registered = await request("/api/register", "POST", {
    username: "newmember",
    password: "MemberPassword2026!",
    name: "测试用户",
    role: "admin",
    studentId: "2330099",
    email: "newmember@tongji.edu.cn",
  });
  assert.equal(registered.result.data.role, "member");
  const cookie = await auth();
  assert.equal(
    (
      await request(
        "/api/profile",
        "PUT",
        {
          name: "林同学",
          campus: "四平路校区",
          contact: "站内联系",
          role: "admin",
        },
        cookie,
      )
    ).response.status,
    403,
  );
  await request("/api/logout", "POST", {}, cookie);
  assert.equal(
    (await request("/api/bootstrap", "GET", undefined, cookie)).response.status,
    401,
  );
  const logs = await db.all(
    "SELECT action,created_at FROM events WHERE actor_id=1 AND action IN ('login','logout')",
  );
  assert.deepEqual(
    logs.map((x) => x.action),
    ["login", "logout"],
  );
  assert.ok(logs.every((x) => x.created_at));
});
test("JSON 类型、跨站来源和输入错误校验", async (t) => {
  const { request, auth } = await fixture(t);
  const cookie = await auth();
  assert.equal(
    (await request("/api/donations", "POST", { title: "" }, cookie)).response
      .status,
    400,
  );
  assert.equal(
    (
      await request("/api/donations", "POST", {}, cookie, {
        origin: "https://untrusted.example",
      })
    ).response.status,
    403,
  );
  assert.equal(
    (
      await request("/api/login", "POST", {
        username: "student",
        password: "wrong",
      })
    ).response.status,
    401,
  );
});
test("新建提交单断网重试使用同一请求标识，只生成一张单，内容冲突被拒绝", async (t) => {
  const { request, auth, donationInput, db } = await fixture(t);
  const cookie = await auth(),
    headers = { "Idempotency-Key": "retry-operation-2026" };
  const [first, second] = await Promise.all([
    request("/api/donations", "POST", donationInput, cookie, headers),
    request("/api/donations", "POST", donationInput, cookie, headers),
  ]);
  assert.equal(first.response.status, 201);
  assert.equal(second.response.status, 201);
  assert.equal(first.result.data.id, second.result.data.id);
  assert.equal((await db.get("SELECT COUNT(*) AS n FROM donations")).n, 1);
  assert.equal(
    (
      await request(
        "/api/donations",
        "POST",
        { ...donationInput, title: "不同内容" },
        cookie,
        headers,
      )
    ).response.status,
    409,
  );
});
test("真实并发争抢最后一件物品，一人成功、一人失败，不超卖或重复冻结", async (t) => {
  const { request, auth, db } = await fixture(t);
  await db.run("UPDATE listings SET total=1,available=1 WHERE id=1");
  const [one, two] = await Promise.all([auth("student"), auth("student2")]);
  const results = await Promise.all([
    request("/api/reservations", "POST", { listingId: 1, quantity: 1 }, one),
    request("/api/reservations", "POST", { listingId: 1, quantity: 1 }, two),
  ]);
  assert.deepEqual(results.map((r) => r.response.status).sort(), [201, 409]);
  const l = await db.get("SELECT * FROM listings WHERE id=1");
  assert.deepEqual([l.total, l.available, l.reserved], [1, 0, 1]);
  assert.equal(
    (
      await db.get(
        "SELECT COUNT(*) AS n FROM reservations WHERE status='reserved'",
      )
    ).n,
    1,
  );
});
test("同一账户用不同请求键并发预约不同物品，积分只够一单时仅冻结一次", async (t) => {
  const { request, auth, db } = await fixture(t);
  await db.run("UPDATE listings SET points=60 WHERE id IN (1,2)");
  const cookie = await auth("student2");
  const reserve = (id) =>
    request(
      "/api/reservations",
      "POST",
      { listingId: id, quantity: 1 },
      cookie,
      {
        "Idempotency-Key": `different-listing-${id}`,
      },
    );

  const results = await Promise.all([reserve(1), reserve(2)]);
  assert.deepEqual(results.map((r) => r.response.status).sort(), [201, 409]);
  const winner = results.find((r) => r.response.status === 201).result.data;
  const rejected = results.find((r) => r.response.status === 409);
  assert.equal(rejected.result.error.code, "INSUFFICIENT_POINTS");
  const replay = await reserve(winner.listing_id);
  assert.equal(replay.response.status, 201);
  assert.equal(replay.result.data.id, winner.id);
  const { data: account } = (
    await request("/api/ledger", "GET", undefined, cookie)
  ).result;
  assert.deepEqual(
    [account.total, account.frozen, account.balance],
    [80, 60, 20],
  );
  assert.deepEqual(
    (await db.all("SELECT listing_id,cost FROM reservations")).map((r) => [
      r.listing_id,
      r.cost,
    ]),
    [[winner.listing_id, 60]],
  );
  assert.equal((await db.get("SELECT COUNT(*) AS n FROM idempotency")).n, 1);
});
test("批量下架与核销并发，剩余预约全部释放且流水与库存守恒", async (t) => {
  const { s, users, request, auth, db } = await fixture(t);
  await db.run("UPDATE listings SET total=2,available=2,points=20 WHERE id=1");
  const input = { listingId: 1, quantity: 1 };
  const first = await s.reserve(users.student, input);
  const second = await s.reserve(users.student2, input);
  const cookie = await auth("school");
  const [withdrawal, redemption] = await Promise.all([
    request(
      "/api/listings/1/withdraw",
      "POST",
      { reason: "整理物品" },
      cookie,
      {
        "Idempotency-Key": "withdraw-concurrent",
      },
    ),
    request("/api/reservations/redeem", "POST", { code: first.code }, cookie, {
      "Idempotency-Key": "redeem-concurrent",
    }),
  ]);
  assert.equal(withdrawal.response.status, 200);
  assert.ok([200, 409].includes(redemption.response.status));
  const redeemed = redemption.response.status === 200;
  assert.deepEqual(
    (await db.all("SELECT id,status FROM reservations ORDER BY id")).map(
      (r) => [r.id, r.status],
    ),
    [
      [first.id, redeemed ? "redeemed" : "cancelled"],
      [second.id, "cancelled"],
    ],
  );
  const stock = await db.get("SELECT * FROM listings WHERE id=1");
  assert.equal(stock.status, "withdrawn");
  assert.deepEqual(
    [stock.total, stock.available, stock.reserved],
    redeemed ? [1, 1, 0] : [2, 2, 0],
  );
  const [one, two] = await Promise.all([
    s.ledger(users.student),
    s.ledger(users.student2),
  ]);
  assert.deepEqual(
    [one.total, one.frozen, two.total, two.frozen],
    [redeemed ? 100 : 120, 0, 80, 0],
  );
  for (const [r, account, terminal] of [
    [first, one, redeemed ? "debit" : "release"],
    [second, two, "release"],
  ]) {
    const prefix = `reservation:${r.id}:`;
    const ledger = account.entries.filter((entry) =>
      entry.source.startsWith(prefix),
    );
    assert.deepEqual(
      ledger.map((entry) => [entry.source, entry.delta]),
      [
        [prefix + terminal, terminal === "debit" ? -20 : 0],
        [prefix + "hold", 0],
      ],
    );
  }
});
test("真实并发机构认领互斥，结果不被覆盖", async (t) => {
  const { s, users, published, auth, request, db } = await fixture(t);
  const { b } = await published();
  const second = await s.createUser(users.admin, {
    username: "partner2",
    password: "JxyDemo2026!",
    name: "第二公益机构",
    role: "institution",
  });
  await s.saveInstitution(users.school, second.id, {
    name: "第二公益机构",
    contact: "机构联系人",
    categories: ["书籍教材"],
    qualification: "课堂测试资格核实",
    active: true,
    approved: true,
    proofs: [],
  });
  const [one, two] = await Promise.all([auth("partner"), auth("partner2")]);
  const outcomes = await Promise.all([
    request(`/api/batches/${b.id}/claim`, "POST", {}, one),
    request(`/api/batches/${b.id}/claim`, "POST", {}, two),
  ]);
  assert.deepEqual(outcomes.map((r) => r.response.status).sort(), [200, 409]);
  assert.ok(
    [3, second.id].includes(
      (await db.get("SELECT institution_id FROM batches WHERE id=?", [b.id]))
        .institution_id,
    ),
  );
});
test("附件允许 10MB 与 5 个，超过限制拒绝；私人照片不向无关用户开放", async (t) => {
  const { auth, base, request, donationInput } = await fixture(t);
  const cookie = await auth(),
    other = await auth("student2");
  const data = Buffer.concat([
    bytes,
    Buffer.alloc(10 * 1024 * 1024 - bytes.length),
  ]);
  const upload = await fetch(base + "/api/files", {
    method: "POST",
    headers: { cookie, "Content-Type": "image/png", "X-File-Name": "test.png" },
    body: data,
  });
  assert.equal(upload.status, 201);
  const file = (await upload.json()).data;
  assert.equal(file.size, 10 * 1024 * 1024);
  assert.equal(
    (await request(file.url, "GET", undefined, other)).response.status,
    403,
  );
  const oversized = await fetch(base + "/api/files", {
    method: "POST",
    headers: { cookie, "Content-Type": "image/png" },
    body: Buffer.concat([data, Buffer.from([0])]),
  });
  assert.equal(oversized.status, 413);
  assert.equal(
    (
      await request(
        "/api/donations",
        "POST",
        { ...donationInput, photos: Array(5).fill(file.url) },
        cookie,
      )
    ).response.status,
    201,
  );
  assert.equal(
    (
      await request(
        "/api/donations",
        "POST",
        { ...donationInput, photos: Array(6).fill(file.url) },
        cookie,
      )
    ).response.status,
    400,
  );
});
test("处理证明审核前禁止提交者直接读附件，审核后按来源授权", async (t) => {
  const { s, users, received, resultInput, db, request, auth } =
    await fixture(t);
  const { b } = await received();
  await s.batchAction(users.partner, b.id, "process", resultInput);
  const r = await db.get("SELECT * FROM process_results WHERE batch_id=?", [
      b.id,
    ]),
    url = JSON.parse(r.proofs)[0],
    cookie = await auth();
  assert.equal(
    (await request(url, "GET", undefined, cookie)).response.status,
    403,
  );
  await s.reviewResult(users.school, r.id, {
    status: "approved",
    reason: "证明已核实",
  });
  assert.equal(
    (await request(url, "GET", undefined, cookie)).response.status,
    200,
  );
});
test("账号可停用，即使有任务也立即阻止会话；已有记录保留供学校重派", async (t) => {
  const { s, users, newDonation, appointment, request, auth, db } =
    await fixture(t);
  const d = await newDonation();
  await s.donationAction(users.student, d.id, "book", appointment);
  await s.donationAction(users.school, d.id, "assign", { collectorId: 2 });
  await s.donationAction(users.collector, d.id, "claim");
  const cookie = await auth("collector");
  await s.updateUser(users.admin, 2, { role: "collector", enabled: 0 });
  assert.equal(
    (await request("/api/donations", "GET", undefined, cookie)).response.status,
    401,
  );
  assert.equal(
    (await db.get("SELECT status FROM donations WHERE id=?", [d.id])).status,
    "accepted",
  );
  assert.equal(
    (
      await request("/api/login", "POST", {
        username: "collector",
        password: "JxyDemo2026!",
      })
    ).response.status,
    403,
  );
  const replacement = await s.createUser(users.admin, {
    username: "collector2",
    password: "JxyDemo2026!",
    name: "替补回收员",
    role: "collector",
  });
  await s.updateUser(users.admin, 2, { role: "institution", enabled: 1 });
  await s.donationAction(users.school, d.id, "assign", {
    collectorId: replacement.id,
  });
  assert.equal(
    (await db.get("SELECT collector_id FROM donations WHERE id=?", [d.id]))
      .collector_id,
    replacement.id,
  );
});
test("密码更改校验旧密码，旧会话失效，新密码可登录", async (t) => {
  const { request, auth } = await fixture(t);
  const cookie = await auth();
  assert.equal(
    (
      await request(
        "/api/password",
        "POST",
        { oldPassword: "wrong", password: "NextPassword2026!" },
        cookie,
      )
    ).response.status,
    400,
  );
  assert.equal(
    (await request("/api/bootstrap", "GET", undefined, cookie)).response.status,
    200,
  );
  assert.equal(
    (
      await request(
        "/api/password",
        "POST",
        { oldPassword: "JxyDemo2026!", password: "NextPassword2026!" },
        cookie,
      )
    ).response.status,
    200,
  );
  assert.equal(
    (await request("/api/bootstrap", "GET", undefined, cookie)).response.status,
    401,
  );
  assert.equal(
    (
      await request("/api/login", "POST", {
        username: "student",
        password: "NextPassword2026!",
      })
    ).response.status,
    200,
  );
});
test("外部身份与称重预留接口验证签名、映射及防重放，不接受外部提权", async (t) => {
  const key = "disposable-integration-test-key",
    f = await fixture(t, { integrationKey: key }),
    { s, users, request, newDonation } = f;
  await s.mapIdentity(users.admin, {
    issuer: "campus-demo",
    subject: "student-external-1",
    userId: 1,
  });
  const signed = (body) => {
    const raw = JSON.stringify(body),
      time = "1792375200000",
      nonce = randomUUID();
    return {
      "x-jxy-time": time,
      "x-jxy-nonce": nonce,
      "x-jxy-signature": createHmac("sha256", key)
        .update(time + "." + nonce + "." + raw)
        .digest("hex"),
    };
  };
  const body = {
      issuer: "campus-demo",
      subject: "student-external-1",
      role: "admin",
    },
    headers = signed(body);
  const result = await request(
    "/api/integrations/identity",
    "POST",
    body,
    undefined,
    headers,
  );
  assert.equal(result.response.status, 200);
  assert.equal(result.result.data.role, "member");
  assert.equal(
    (
      await request(
        "/api/integrations/identity",
        "POST",
        body,
        undefined,
        headers,
      )
    ).response.status,
    409,
  );
  const { b } = await f.received();
  const notice = {
    batchId: b.id,
    institutionId: users.partner.id,
    message: "外部机构待核实回执",
  };
  const acceptedNotice = await request(
    "/api/integrations/partner-event",
    "POST",
    notice,
    undefined,
    signed(notice),
  );
  assert.equal(acceptedNotice.response.status, 200);
  assert.equal(acceptedNotice.result.data.requiresHumanConfirmation, true);
  assert.equal(
    (await f.db.get("SELECT status FROM batches WHERE id=?", [b.id])).status,
    "received",
  );
  const wrong = { ...notice, institutionId: users.student.id };
  assert.equal(
    (
      await request(
        "/api/integrations/partner-event",
        "POST",
        wrong,
        undefined,
        signed(wrong),
      )
    ).response.status,
    403,
  );
  const d = await newDonation(),
    reading = { donationId: d.id, deviceId: "scale-1", weight: 1.5 };
  assert.equal(
    (
      await request(
        "/api/integrations/weighing",
        "POST",
        reading,
        undefined,
        signed(reading),
      )
    ).response.status,
    200,
  );
  assert.equal(
    (
      await request("/api/integrations/identity", "POST", body, undefined, {
        ...signed(body),
        "x-jxy-signature": "0".repeat(64),
      })
    ).response.status,
    403,
  );
});
test("数据库重启保留数据，不重复灌入种子；状态更新版本立即可查询", async (t) => {
  const { db, s, users, auth, request } = await fixture(t);
  const cookie = await auth(),
    before = (await request("/api/updates", "GET", undefined, cookie)).result
      .data.version;
  await s.reserve(users.student, { listingId: 1, quantity: 1 });
  const after = (await request("/api/updates", "GET", undefined, cookie)).result
    .data.version;
  assert.ok(after > before);
  const { openDatabase, seedDatabase } = await import("../server/db.mjs");
  const second = await openDatabase(db.url);
  await seedDatabase(second);
  assert.equal(
    (await second.get("SELECT COUNT(*) AS n FROM reservations")).n,
    1,
  );
  assert.equal((await second.get("SELECT COUNT(*) AS n FROM listings")).n, 3);
  await second.close();
});
test("非演示数据库不包含示例账号、积分和库存", async (t) => {
  const { request } = await fixture(t, {
    demo: false,
    adminPassword: "InitialStrongPassword2026!",
  });
  assert.equal(
    (
      await request("/api/login", "POST", {
        username: "student",
        password: "JxyDemo2026!",
      })
    ).response.status,
    401,
  );
  const login = await request("/api/login", "POST", {
    username: "admin",
    password: "InitialStrongPassword2026!",
  });
  assert.equal(login.response.status, 200);
  const cookie = login.response.headers.get("set-cookie").split(";")[0];
  assert.equal(
    (await request("/api/users", "GET", undefined, cookie)).result.data.length,
    1,
  );
  assert.equal(
    (await request("/api/listings", "GET", undefined, cookie)).result.data
      .length,
    0,
  );
});
