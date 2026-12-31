// 2026-12-06 Bug 清单的回归用例，编号与清单一致。
import test from "node:test";
import assert from "node:assert/strict";
import { fixture, PNG } from "./helpers.mjs";
import { canonical } from "../server/idempotency.mjs";

test("01 草稿数量留空：保存、重开、再保存都保持未填写", async (t) => {
  const { s, users } = await fixture(t);
  const d = await s.createDonation(users.student, { draft: true, title: "没想好几件", quantity: "" });
  assert.equal(d.quantity, 0);
  const again = await s.donationAction(users.student, d.id, "save", {
    title: "没想好几件",
    quantity: "",
  });
  assert.equal(again.quantity, 0);
  assert.equal((await s.donationDetails(users.student, d.id)).quantity, 0);
  await assert.rejects(
    () => s.donationAction(users.student, d.id, "submit", { title: "没想好几件", category: "书籍教材", quantity: "", description: "x", preference: "优先共享", campus: "四平路校区" }),
    /数量/,
  );
});

test("02 两个页面编辑同一份草稿：旧页面保存时被提示，不覆盖新名称", async (t) => {
  const f = await fixture(t);
  const { s, users } = f;
  const created = await s.createDonation(users.student, { draft: true, title: "旧名称", description: "旧说明" });
  // 两个页面打开时看到的是同一个版本（时钟不动，也要能分辨先后）
  const opened = await s.donationDetails(users.student, created.id);
  assert.equal(opened.revision, 1);
  const a = await s.donationAction(users.student, created.id, "save", {
    title: "新名称",
    description: "旧说明",
    baseRevision: opened.revision,
  });
  assert.equal(a.title, "新名称");
  await assert.rejects(
    () => s.donationAction(users.student, created.id, "save", { title: "旧名称", description: "新说明", baseRevision: String(opened.revision) }),
    (error) => error.status === 409 && /别的页面保存过/.test(error.message),
  );
  await assert.rejects(
    () => s.donationAction(users.student, created.id, "submit", { ...f.donationInput, baseRevision: opened.revision }),
    /别的页面保存过/,
  );
  const current = await s.donationDetails(users.student, created.id);
  assert.equal(current.title, "新名称");
  assert.equal(current.description, "旧说明");
  assert.equal(current.revision, 2);
  const b = await s.donationAction(users.student, created.id, "save", {
    title: "新名称",
    description: "新说明",
    baseRevision: current.revision,
  });
  assert.equal(b.description, "新说明");
  // 也支持按保存时间比对
  f.advance(0.01);
  const c = await s.donationAction(users.student, created.id, "save", { title: "新名称", description: "再改", baseUpdatedAt: b.updated_at });
  await assert.rejects(
    () => s.donationAction(users.student, created.id, "save", { title: "x", baseUpdatedAt: b.updated_at }),
    /别的页面保存过/,
  );
  assert.equal(c.description, "再改");
});

test("03 草稿里已保存的照片可以移除，文件一并清理", async (t) => {
  const { s, users, db } = await fixture(t);
  const d = await s.createDonation(users.student, { draft: true, title: "误传了照片", photos: [PNG, PNG] });
  assert.equal(d.photos.length, 2);
  const one = await s.donationAction(users.student, d.id, "save", { title: "误传了照片", photos: [d.photos[1]] });
  assert.deepEqual(one.photos, [d.photos[1]]);
  assert.equal((await db.get("SELECT COUNT(*) AS n FROM files")).n, 1);
  const none = await s.donationAction(users.student, d.id, "save", { title: "误传了照片", photos: [] });
  assert.deepEqual(none.photos, []);
  assert.equal((await db.get("SELECT COUNT(*) AS n FROM files")).n, 0);
});

test("05 回收员位置：超过 2 分钟标记为不新鲜，满 30 分钟不再当作当前位置", async (t) => {
  const f = await fixture(t);
  const { s, users, appointment } = f;
  const d = await f.newDonation();
  await s.donationAction(users.student, d.id, "book", { ...appointment, lat: 31.2841, lng: 121.4973 });
  await s.donationAction(users.school, d.id, "assign", { collectorId: 2 });
  await s.donationAction(users.collector, d.id, "claim");
  await s.donationAction(users.collector, d.id, "depart");
  await s.reportPosition(users.collector, { lat: 31.2826, lng: 121.4982 });
  const fresh = await s.track(users.student, d.id);
  assert.equal(fresh.collector.stale, false);
  assert.equal(fresh.position_expired, false);
  f.advance(3 / 60);
  const stale = await s.track(users.student, d.id);
  assert.equal(stale.collector.stale, true);
  assert.equal(stale.collector.lat, 31.2826);
  f.advance(27 / 60);
  const expired = await s.track(users.student, d.id);
  assert.equal(expired.collector, null);
  assert.equal(expired.position_expired, true);
  assert.equal(expired.last_seen_at, fresh.collector.updated_at);
  await s.reportPosition(users.collector, { lat: 31.283, lng: 121.498 });
  const back = await s.track(users.student, d.id);
  assert.equal(back.collector.lat, 31.283);
  assert.equal(back.collector.stale, false);
});

test("06 地址服务返回维护页或出错时，提示可以手动选点", async (t) => {
  let mode = "html";
  const fetcher = async () => {
    if (mode === "html")
      return { ok: true, json: async () => { throw new SyntaxError("Unexpected token <"); } };
    if (mode === "503") return { ok: false, status: 503, json: async () => ({}) };
    throw new Error("ECONNRESET");
  };
  const f = await fixture(t, { geocoder: { url: "https://geo.test", userAgent: "t", fetcher } });
  const cookie = await f.auth("student");
  for (const [next, q] of [["html", "图书馆"], ["503", "体育馆"], ["down", "大礼堂"]]) {
    mode = next;
    const r = await f.request("/api/places?q=" + encodeURIComponent(q), "GET", undefined, cookie);
    assert.equal(r.response.status, 502, next);
    assert.match(r.result.error.message, /地图上点/, next);
    assert.match(r.result.error.message, /已填内容不受影响/, next);
  }
});

test("07 不存在的日期在服务层被拒绝，不会保存成别的日子", async (t) => {
  const f = await fixture(t);
  const { s, users, appointment, db } = f;
  const d = await f.newDonation();
  for (const bad of ["2027-02-30T02:00:00.000Z", "2027-02-30T10:00", "2027-04-31T10:00:00+08:00", "2027-13-01T10:00", "2027-01-15T24:30", "明天上午", "2027/01/15 10:00"])
    await assert.rejects(
      () => s.donationAction(users.student, d.id, "book", { ...appointment, appointment: bad }),
      /预约时间(不是有效的日期|格式无效)/,
      bad,
    );
  assert.equal((await db.get("SELECT appointment,status FROM donations WHERE id=?", [d.id])).appointment, null);
  const leap = await s.donationAction(users.student, d.id, "book", { ...appointment, appointment: "2028-02-29T02:00:00.000Z" });
  assert.equal(leap.appointment, "2028-02-29T02:00:00.000Z");
});

test("08 机构处理时间不能早于批次接收时间", async (t) => {
  const f = await fixture(t);
  const { s, users } = f;
  f.advance(2);
  const r = await f.received();
  const received = (await f.db.get("SELECT received_at FROM batches WHERE id=?", [r.b.id])).received_at;
  const early = new Date(Date.parse(received) - 60000).toISOString();
  await assert.rejects(
    () => s.batchAction(users.partner, r.b.id, "process", { ...f.resultInput, processTime: early }),
    /不能早于机构接收/,
  );
  assert.equal((await f.db.get("SELECT COUNT(*) AS n FROM process_results")).n, 0);
  await s.batchAction(users.partner, r.b.id, "process", { ...f.resultInput, processTime: received });
  assert.equal((await f.db.get("SELECT COUNT(*) AS n FROM process_results")).n, 1);
});

test("09 领取期限过后，物品不再是可预约状态", async (t) => {
  const f = await fixture(t);
  const { s, users } = f;
  const { l } = await f.listed();
  const mine = (rows) => rows.find((row) => row.id === l.id);
  assert.equal(mine(await s.listings(users.student2)).status, "approved");
  f.advance(24 * 7);
  assert.equal(mine(await s.listings(users.student2)), undefined);
  assert.equal(mine(await s.listings(users.collector)), undefined);
  assert.equal(mine(await s.listings(users.school)).status, "ended");
  assert.equal(mine(await s.listings(users.partner)).status, "ended");
  // 还没到期的其他物品不受影响
  assert.ok((await s.listings(users.student2)).every((row) => row.status === "approved"));
  await assert.rejects(() => s.reserve(users.student2, { listingId: l.id, quantity: 1 }));
});

test("10 同一笔提交重试：字段顺序不同也返回原记录，不产生重复", async (t) => {
  assert.equal(canonical({ b: 1, a: [{ d: 2, c: 3 }], e: undefined }), canonical({ a: [{ c: 3, d: 2 }], b: 1 }));
  assert.notEqual(canonical({ a: [1, 2] }), canonical({ a: [2, 1] }));
  const f = await fixture(t);
  const cookie = await f.auth("student");
  const body = { title: "英语词典", category: "书籍教材", quantity: 1, description: "完好", photos: [], preference: "优先共享", campus: "四平路校区" };
  const reordered = Object.fromEntries(Object.entries(body).reverse());
  const key = { "Idempotency-Key": "retry-key-0001" };
  const first = await f.request("/api/donations", "POST", body, cookie, key);
  const second = await f.request("/api/donations", "POST", reordered, cookie, key);
  assert.equal(first.response.status, 201, first.result.error?.message);
  assert.ok([200, 201].includes(second.response.status), second.result.error?.message);
  assert.equal(second.result.data.id, first.result.data.id);
  assert.equal((await f.db.get("SELECT COUNT(*) AS n FROM donations")).n, 1);
  const different = await f.request("/api/donations", "POST", { ...body, quantity: 2 }, cookie, key);
  assert.equal(different.response.status, 409);
});
