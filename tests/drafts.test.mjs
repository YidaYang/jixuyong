import test from "node:test";
import assert from "node:assert/strict";
import { fixture, PNG } from "./helpers.mjs";

test("草稿只有本人可见：学校的列表、详情、履历、撤销、照片和审计里都没有", async (t) => {
  const f = await fixture(t);
  const { s, users, request, auth } = f;
  const d = await s.createDonation(users.student, {
    draft: true,
    title: "还没想好",
    photos: [PNG],
  });
  assert.equal(d.status, "draft");
  assert.equal((await s.donations(users.student)).length, 1);
  assert.equal((await s.donations(users.school)).length, 0);
  await assert.rejects(() => s.donationDetails(users.school, d.id), /不存在/);
  await assert.rejects(() => s.timeline(users.school, d.id), /不存在/);
  await assert.rejects(() => s.track(users.school, d.id), /不存在/);
  await assert.rejects(
    () => s.donationAction(users.school, d.id, "void", { reason: "测试" }),
    /不存在/,
  );
  await assert.rejects(() => s.donationDetails(users.student2, d.id), /不存在/);
  const [owner, school, admin] = await Promise.all([
    auth("student"),
    auth("school"),
    auth("admin"),
  ]);
  const photo = d.photos[0];
  assert.equal((await request(photo, "GET", undefined, owner)).response.status, 200);
  assert.equal((await request(photo, "GET", undefined, school)).response.status, 403);
  assert.equal((await request(photo, "GET", undefined, admin)).response.status, 403);
  const hidden = ["draft_saved", "draft_deleted"];
  assert.ok((await s.audit(users.admin)).every((e) => !hidden.includes(e.action)));

  // 提交以后才进入学校视野；存草稿的履历仍然只给本人看。
  await s.donationAction(users.student, d.id, "submit", {
    ...f.donationInput,
    photos: d.photos,
  });
  assert.equal((await s.donations(users.school)).length, 1);
  assert.equal((await request(photo, "GET", undefined, school)).response.status, 200);
  const mine = await s.timeline(users.student, d.id);
  assert.ok(mine.some((e) => e.action === "draft_saved"));
  const theirs = await s.timeline(users.school, d.id);
  assert.ok(theirs.some((e) => e.action === "submitted"));
  assert.ok(theirs.every((e) => e.action !== "draft_saved"));
});

test("草稿数量：可以先不填，填了必须是整数，不会被四舍五入", async (t) => {
  const { s, users } = await fixture(t);
  for (const quantity of [1.5, "1.5", "abc", -1, 501])
    await assert.rejects(
      () => s.createDonation(users.student, { draft: true, title: "x", quantity }),
      /数量须为 1–500 的整数/,
      String(quantity),
    );
  const empty = await s.createDonation(users.student, {
    draft: true,
    title: "没填数量",
    quantity: "",
  });
  assert.equal(empty.quantity, 0);
  const d = await s.createDonation(users.student, {
    draft: true,
    title: "三本书",
    quantity: "3",
  });
  assert.equal(d.quantity, 3);
  await assert.rejects(
    () => s.donationAction(users.student, d.id, "save", { title: "三本书", quantity: 2.5 }),
    /整数/,
  );
  assert.equal((await s.donationDetails(users.student, d.id)).quantity, 3);
});

test("草稿可以由本人删除，随草稿上传的照片一并清理", async (t) => {
  const f = await fixture(t);
  const { s, users, db, request, auth } = f;
  const d = await s.createDonation(users.student, {
    draft: true,
    title: "不想捐了",
    photos: [PNG],
  });
  assert.ok(
    (await s.donationDetails(users.student, d.id)).available_actions.includes("delete"),
  );
  await assert.rejects(() => s.deleteDraft(users.student2, d.id), /本人/);
  await assert.rejects(() => s.deleteDraft(users.school, d.id), /权限/);
  const submitted = await f.newDonation();
  await assert.rejects(() => s.deleteDraft(users.student, submitted.id), /只有草稿/);
  const cookie = await auth("student");
  const removed = await request(`/api/donations/${d.id}/delete`, "POST", {}, cookie);
  assert.equal(removed.response.status, 200, removed.result.error?.message);
  assert.deepEqual(removed.result.data, { id: d.id, deleted: true });
  assert.deepEqual(
    (await s.donations(users.student)).map((row) => row.id),
    [submitted.id],
  );
  assert.equal((await db.get("SELECT COUNT(*) AS n FROM files")).n, 0);
  assert.equal((await request(d.photos[0], "GET", undefined, cookie)).response.status, 404);
  await assert.rejects(() => s.deleteDraft(users.student, d.id), /不存在/);
});

test("核销领取码：带空格、短横线或小写都能识别", async (t) => {
  const f = await fixture(t);
  const { s, users } = f;
  const { l } = await f.listed();
  const r = await s.reserve(users.student2, { listingId: l.id, quantity: 1 });
  // 页面按四位一组显示；复制时可能带空格、短横线，或被输入法改成小写。
  const messy = `  ${r.code.slice(0, 4)}-${r.code.slice(4, 8)} ${r.code.slice(8).replace(/(.{4})(?=.)/g, "$1 ")} `.toLowerCase();
  assert.notEqual(messy, r.code);
  await assert.rejects(() => s.redeem(users.school, { code: "0000 0000" }), /不存在/);
  await s.redeem(users.school, { code: messy });
  assert.equal((await s.reservations(users.student2))[0].status, "redeemed");
});
