import test from "node:test";
import assert from "node:assert/strict";
import { fixture, PNG } from "./helpers.mjs";
import { mapSettings, coordinates } from "../server/domain.mjs";
import { seedDemoMap, DEMO_POINTS } from "../server/db.mjs";

const spot = { lat: 31.28412, lng: 121.49731 };

test("底图配置：默认、关闭、自定义与非法值", () => {
  const standard = mapSettings({});
  assert.equal(standard.coords, "wgs84");
  assert.deepEqual(standard.origins, ["https://tile.openstreetmap.org"]);
  assert.equal(mapSettings({ MAP_TILE_URL: "none" }).tiles, "");
  assert.deepEqual(mapSettings({ MAP_TILE_URL: "none" }).origins, []);
  const custom = mapSettings({
    MAP_TILE_URL: "https://t{s}.example.edu/{z}/{x}/{y}.png",
    MAP_TILE_SUBDOMAINS: "12",
    MAP_TILE_COORDS: "gcj02",
  });
  assert.deepEqual(custom.origins, [
    "https://t1.example.edu",
    "https://t2.example.edu",
  ]);
  assert.throws(() => mapSettings({ MAP_TILE_URL: "https://example.edu/a.png" }));
  assert.throws(() => mapSettings({ MAP_TILE_COORDS: "bd09" }));
  assert.deepEqual(coordinates({}), { lat: null, lng: null });
  assert.throws(() => coordinates({ lat: 31.2 }), /重新标记/);
  assert.throws(() => coordinates({ lat: 131, lng: 121 }), /重新标记/);
});

test("回收点坐标可维护；未登录只能看到公开的点位信息", async (t) => {
  const f = await fixture(t, { map: mapSettings({}) });
  const { s, users, request } = f;
  const base = {
    name: "西南宿舍区回收点",
    campus: "四平路校区",
    location: "西南一楼东侧",
    contact: "站内工作人员",
    openTime: "09:00",
    closeTime: "18:00",
    categories: ["书籍教材"],
    staffIds: [users.collector.id],
  };
  const created = await s.saveLocation(users.school, null, { ...base, ...spot });
  assert.equal(created.lat, spot.lat);
  assert.equal(created.lng, spot.lng);
  await assert.rejects(
    () => s.saveLocation(users.school, created.id, { ...base, lat: 200, lng: 1 }),
    /重新标记/,
  );
  const cleared = await s.saveLocation(users.school, created.id, base);
  assert.equal(cleared.lat, null);
  const { response, result } = await request("/api/map");
  assert.equal(response.status, 200);
  assert.match(
    response.headers.get("content-security-policy"),
    /img-src 'self' data: https:\/\/tile\.openstreetmap\.org;/,
  );
  assert.equal(result.data.origins, undefined);
  assert.ok(result.data.campuses["四平路校区"]);
  assert.equal(result.data.points.length, 2);
  for (const point of result.data.points) {
    assert.equal(point.contact, undefined);
    assert.equal(point.staff_ids, undefined);
  }
  assert.equal(result.data.points[0].lat, DEMO_POINTS[0][3]);
});

test("演示点位只在初始状态补一次", async (t) => {
  const { db } = await fixture(t);
  await db.run("UPDATE collection_points SET lat=NULL,lng=NULL WHERE id=1");
  await seedDemoMap(db);
  const points = await db.all("SELECT * FROM collection_points ORDER BY id");
  assert.equal(points.length, DEMO_POINTS.length);
  assert.equal(points[0].lat, DEMO_POINTS[0][3]);
  await seedDemoMap(db);
  assert.equal(
    (await db.get("SELECT COUNT(*) AS n FROM collection_points")).n,
    DEMO_POINTS.length,
  );
});

test("预约保存地图位置：上门用标记点，定点用点位坐标，机构看不到", async (t) => {
  const f = await fixture(t);
  const { s, users, appointment, db } = f;
  const d = await f.newDonation();
  await assert.rejects(
    () =>
      s.donationAction(users.student, d.id, "book", { ...appointment, lat: 31 }),
    /重新标记/,
  );
  const booked = await s.donationAction(users.student, d.id, "book", {
    ...appointment,
    ...spot,
  });
  assert.equal(booked.lat, spot.lat);
  assert.equal(booked.lng, spot.lng);
  await s.donationAction(users.school, d.id, "assign", { collectorId: 2 });
  const [task] = await s.donations(users.collector);
  assert.equal(task.lat, spot.lat);
  await s.donationAction(users.collector, d.id, "claim");
  const moved = { lat: 31.2851, lng: 121.4999 };
  await s.donationAction(users.student, d.id, "reschedule", {
    ...appointment,
    ...moved,
    location: "图书馆南门",
    reason: "换个地方",
  });
  assert.equal((await db.get("SELECT lat FROM donations WHERE id=?", [d.id])).lat, spot.lat);
  await s.donationAction(users.collector, d.id, "decide-change", {
    accept: true,
  });
  const after = await s.donationDetails(users.student, d.id);
  assert.equal(after.lat, moved.lat);
  assert.equal(after.location, "图书馆南门");

  const fixed = await f.newDonation();
  const atPoint = await s.donationAction(users.student, fixed.id, "book", {
    ...appointment,
    method: "定点回收",
    pointId: 1,
    lat: 1,
    lng: 1,
  });
  assert.equal(atPoint.lat, DEMO_POINTS[0][3]);
  assert.equal(
    (await s.donationDetails(users.student, fixed.id)).point_name,
    DEMO_POINTS[0][0],
  );
});

test("机构看不到提交者的地图位置", async (t) => {
  const f = await fixture(t);
  const { s, users, db } = f;
  const { d } = await f.received();
  await db.run("UPDATE donations SET lat=?,lng=? WHERE id=?", [
    spot.lat,
    spot.lng,
    d.id,
  ]);
  const [row] = await s.donations(users.partner);
  assert.equal(row.id, d.id);
  assert.equal(row.lat, undefined);
  assert.equal(row.lng, undefined);
  assert.equal(row.location, undefined);
});

test("定点回收：点位工作人员在交接前可以查看旧物照片", async (t) => {
  const f = await fixture(t);
  const { s, users, request, auth, appointment } = f;
  const d = await s.createDonation(users.student, {
    ...f.donationInput,
    photos: [PNG],
  });
  const photo = d.photos[0];
  const [collector, outsider] = await Promise.all([
    auth("collector"),
    auth("student2"),
  ]);
  assert.equal(
    (await request(photo, "GET", undefined, collector)).response.status,
    403,
    "未预约到点位前不可见",
  );
  await s.donationAction(users.student, d.id, "book", {
    ...appointment,
    method: "定点回收",
    pointId: 1,
  });
  assert.equal(
    (await request(photo, "GET", undefined, collector)).response.status,
    200,
  );
  assert.equal(
    (await request(photo, "GET", undefined, outsider)).response.status,
    403,
  );
});

test("交接确认后回收员停用：学校可改派他人完成分类", async (t) => {
  const f = await fixture(t);
  const { s, users, db } = f;
  const d = await f.collected();
  const { id } = await db.run(
    "INSERT INTO users(username,password,name,role,campus,approved,created_at) SELECT 'collector2',password,'二号回收员','collector',campus,1,created_at FROM users WHERE id=?",
    [users.collector.id],
  );
  const second = await db.get("SELECT * FROM users WHERE id=?", [id]);
  await assert.rejects(
    () => s.donationAction(users.school, d.id, "assign", { collectorId: id }),
    /原回收员仍可用/,
  );
  assert.ok(
    !(await s.donationDetails(users.school, d.id)).available_actions.includes(
      "assign",
    ),
  );
  await db.run("UPDATE users SET enabled=0 WHERE id=?", [users.collector.id]);
  assert.ok(
    (await s.donationDetails(users.school, d.id)).available_actions.includes(
      "assign",
    ),
  );
  const reassigned = await s.donationAction(users.school, d.id, "assign", {
    collectorId: id,
    reason: "原回收员离岗",
  });
  assert.equal(reassigned.status, "collected");
  assert.equal(reassigned.collector_id, id);
  const done = await s.donationAction(second, d.id, "classify", {
    classification: "可再利用",
  });
  assert.equal(done.status, "classified");
});

test("取消预约会关闭未处理的交接异常，重新预约不沿用旧的交接数据", async (t) => {
  const f = await fixture(t);
  const { s, users, appointment, db } = f;
  const d = await f.newDonation();
  await s.donationAction(users.student, d.id, "book", appointment);
  await s.donationAction(users.school, d.id, "assign", { collectorId: 2 });
  await s.donationAction(users.collector, d.id, "claim");
  await s.donationAction(users.collector, d.id, "handover", {
    quantity: 2,
    weight: 1.5,
    photos: [PNG],
  });
  await s.donationAction(users.collector, d.id, "issue", {
    reason: "现场数量有争议",
  });
  await s.donationAction(users.student, d.id, "cancel", { reason: "改天再约" });
  const [issue] = await s.handoverIssues(users.school);
  assert.equal(issue.status, "resolved");
  await assert.rejects(
    () =>
      s.resolveIssue(users.school, issue.id, {
        decision: "terminate",
        response: "重复处理",
      }),
    /已经处理/,
  );
  await s.donationAction(users.student, d.id, "book", appointment);
  const row = await db.get("SELECT * FROM donations WHERE id=?", [d.id]);
  assert.equal(row.status, "pending");
  assert.equal(row.actual_quantity, null);
  assert.equal(row.weight, null);
  assert.equal(row.handover_photos, null);
  await s.donationAction(users.school, d.id, "assign", { collectorId: 2 });
  await s.donationAction(users.collector, d.id, "claim");
  const again = await s.donationAction(users.collector, d.id, "handover", {
    quantity: 2,
    weight: 1.2,
    photos: [PNG],
  });
  assert.equal(again.status, "awaiting_confirmation");
});

test("空请求体返回 400 而不是 500；登录成功不占用限流次数", async (t) => {
  const f = await fixture(t);
  const { request, auth } = f;
  for (const path of ["/api/login", "/api/register"])
    assert.equal((await request(path, "POST")).response.status, 400, path);
  const cookie = await auth("student");
  assert.equal(
    (await request("/api/password", "POST", undefined, cookie)).response.status,
    400,
  );
  assert.equal(
    (await request("/api/donations", "POST", { title: "x" })).response.status,
    401,
  );
  for (let i = 0; i < 45; i++) await auth("student");
});

test("发布机构看不到领取码；过期会话会被清理", async (t) => {
  const f = await fixture(t);
  const { s, users, db } = f;
  const { l } = await f.listed();
  const r = await s.reserve(users.student2, { listingId: l.id, quantity: 1 });
  assert.ok(r.code);
  const [mine] = await s.reservations(users.student2);
  assert.equal(mine.code, r.code);
  const [forPublisher] = await s.reservations(users.partner);
  assert.equal(forPublisher.id, r.id);
  assert.equal(forPublisher.code, undefined);
  assert.ok((await s.reservations(users.school))[0].code);

  await f.auth("student");
  const before = (await db.get("SELECT COUNT(*) AS n FROM sessions")).n;
  assert.ok(before >= 1);
  f.advance(13);
  await s.cleanup();
  assert.equal((await db.get("SELECT COUNT(*) AS n FROM sessions")).n, 0);
});

test("上门行程：出发后提交者能看到回收员位置，交接后不再提供", async (t) => {
  const f = await fixture(t);
  const { s, users, appointment, db } = f;
  const d = await f.newDonation();
  await s.donationAction(users.student, d.id, "book", { ...appointment, ...spot });
  await s.donationAction(users.school, d.id, "assign", { collectorId: 2 });
  const here = { lat: 31.2826, lng: 121.4982 };
  await assert.rejects(
    () => s.donationAction(users.collector, d.id, "depart"),
    /已接单/,
  );
  await s.donationAction(users.collector, d.id, "claim");
  assert.deepEqual(await s.reportPosition(users.collector, here), {
    tracking: false,
  });
  assert.equal((await s.track(users.student, d.id)).collector, null);
  await assert.rejects(
    () => s.donationAction(users.collector, d.id, "arrive"),
    /先点出发/,
  );
  assert.ok(
    (await s.donationDetails(users.collector, d.id)).available_actions.includes(
      "depart",
    ),
  );
  await s.donationAction(users.collector, d.id, "depart");
  const inbox = await s.inbox(users.student);
  assert.equal(inbox.items[0].action, "departed");
  assert.ok(
    (await s.donationDetails(users.collector, d.id)).available_actions.includes(
      "arrive",
    ),
  );
  await assert.rejects(
    () => s.donationAction(users.collector, d.id, "depart"),
    /途中/,
  );
  await assert.rejects(() => s.reportPosition(users.student, here), /权限/);
  await assert.rejects(() => s.reportPosition(users.collector, {}), /当前位置/);
  assert.deepEqual(await s.reportPosition(users.collector, here), {
    tracking: true,
  });
  const live = await s.track(users.student, d.id);
  assert.equal(live.collector.lat, here.lat);
  assert.equal(live.destination.lat, spot.lat);
  assert.ok(live.departed_at);
  assert.equal(live.arrived_at, null);
  await assert.rejects(() => s.track(users.student2, d.id), /本人/);
  await assert.rejects(() => s.track(users.partner, d.id), /权限/);
  await s.donationAction(users.collector, d.id, "arrive");
  assert.ok((await s.track(users.student, d.id)).arrived_at);
  assert.equal((await s.inbox(users.student)).items[0].action, "arrived");
  await s.donationAction(users.collector, d.id, "handover", {
    quantity: 2,
    weight: 1.5,
    photos: [PNG],
  });
  const after = await s.track(users.student, d.id);
  assert.equal(after.collector, null);
  assert.equal(after.departed_at, null);

  // 退回重填后回到“已接单”，上一趟的位置不再沿用，需要重新出发并上报。
  await s.donationAction(users.student, d.id, "dispute", { reason: "数量不对" });
  f.advance(1);
  await s.donationAction(users.collector, d.id, "depart");
  assert.equal((await s.track(users.student, d.id)).collector, null);
  f.advance(25);
  await s.cleanup();
  assert.equal(
    (await db.get("SELECT COUNT(*) AS n FROM collector_positions")).n,
    0,
  );
});

test("行程轮询通过 HTTP 可用：上报位置与查询进度", async (t) => {
  const f = await fixture(t);
  const { s, users, appointment, request, auth } = f;
  const d = await f.newDonation();
  await s.donationAction(users.student, d.id, "book", { ...appointment, ...spot });
  await s.donationAction(users.school, d.id, "assign", { collectorId: 2 });
  await s.donationAction(users.collector, d.id, "claim");
  const [member, collector] = await Promise.all([auth("student"), auth("collector")]);
  const depart = await request(
    `/api/donations/${d.id}/depart`,
    "POST",
    { lat: 31.2826, lng: 121.4982 },
    collector,
  );
  assert.equal(depart.response.status, 200, depart.result.error?.message);
  const moved = await request(
    "/api/position",
    "POST",
    { lat: 31.283, lng: 121.4979 },
    collector,
  );
  assert.deepEqual(moved.result.data, { tracking: true });
  const seen = await request(
    `/api/donations/${d.id}/track`,
    "GET",
    undefined,
    member,
  );
  assert.equal(seen.response.status, 200);
  assert.equal(seen.result.data.collector.lat, 31.283);
  assert.equal(
    (await request("/api/position", "POST", { lat: 31.283, lng: 121.4979 }, member))
      .response.status,
    403,
  );
});

test("地址搜索：代请求、整理结果、缓存，关闭时不发请求", async (t) => {
  const calls = [];
  const fetcher = async (address) => {
    calls.push(address);
    const body = address.includes("/reverse")
      ? {
          name: "同济大学图书馆",
          display_name: "同济大学图书馆, 1239, 四平路, 杨浦区, 上海市, 200092, 中国",
          lat: "31.28541",
          lon: "121.49944",
        }
      : [
          {
            name: "同济大学图书馆",
            display_name: "同济大学图书馆, 1239, 四平路, 杨浦区, 上海市, 200092, 中国",
            lat: "31.28541",
            lon: "121.49944",
          },
          { name: "", display_name: "坏数据", lat: "x", lon: "y" },
        ];
    return { ok: true, json: async () => body };
  };
  const f = await fixture(t, {
    geocoder: { url: "https://geo.test", userAgent: "test", fetcher },
  });
  const { request, auth } = f;
  assert.equal((await request("/api/places?q=图书馆")).response.status, 401);
  const cookie = await auth("student");
  const boot = await request("/api/bootstrap", "GET", undefined, cookie);
  assert.equal(boot.result.data.map.search, true);
  const path = "/api/places?campus=" + encodeURIComponent("四平路校区") + "&q=" + encodeURIComponent("同济大学图书馆");
  const first = await request(path, "GET", undefined, cookie);
  assert.equal(first.response.status, 200, first.result.error?.message);
  assert.deepEqual(first.result.data.items, [
    {
      name: "同济大学图书馆",
      address: "上海市杨浦区四平路1239",
      lat: 31.28541,
      lng: 121.49944,
    },
  ]);
  assert.match(calls[0], /^https:\/\/geo\.test\/search\?.*countrycodes=cn/);
  await request(path, "GET", undefined, cookie);
  assert.equal(calls.length, 1, "相同搜索走缓存");
  assert.equal(
    (await request("/api/places?q=a", "GET", undefined, cookie)).response.status,
    400,
  );
  const back = await request("/api/places?lat=31.28541&lng=121.49944", "GET", undefined, cookie);
  assert.equal(back.result.data.items[0].name, "同济大学图书馆");
  assert.match(calls[1], /\/reverse\?/);

  const off = await fixture(t, { geocoder: { url: "" } });
  const session = await off.auth("student");
  const none = await off.request("/api/places?q=" + encodeURIComponent("图书馆"), "GET", undefined, session);
  assert.deepEqual(none.result.data, { enabled: false, items: [] });
  assert.equal(
    (await off.request("/api/bootstrap", "GET", undefined, session)).result.data.map.search,
    false,
  );
});
