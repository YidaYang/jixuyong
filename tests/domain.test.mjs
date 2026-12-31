import test from "node:test";
import assert from "node:assert/strict";
import { fixture, PNG } from "./helpers.mjs";

test("学校超期清单从确认接收起算，并在学校审核完成后移除", async (t) => {
  const f = await fixture(t);
  const { b } = await f.published();
  const { s, users, advance } = f;
  const overdue = async () => (await s.stats(users.school)).overdueBatches;
  advance(24 * 5);
  assert.deepEqual(await overdue(), []);
  await s.batchAction(users.partner, b.id, "claim");
  advance(24 * 5);
  assert.deepEqual(await overdue(), []);
  const received = await s.batchAction(users.partner, b.id, "receive", {
    quantity: b.quantity,
  });
  advance(24 * 3);
  assert.deepEqual(await overdue(), []);
  advance(1);
  const [late] = await overdue();
  assert.deepEqual(
    [late.id, late.institution_name, late.received_at, late.elapsedDays],
    [b.id, users.partner.name, received.received_at, 3],
  );
  // 处理时间不能早于接收时间：这里在接收之后一天处理。
  await s.batchAction(users.partner, b.id, "process", {
    ...f.resultInput,
    processTime: new Date(
      Date.parse(received.received_at) + 86400000,
    ).toISOString(),
  });
  assert.equal((await overdue())[0].result_status, "pending");
  const result = await f.db.get(
    "SELECT id FROM process_results WHERE batch_id=?",
    [b.id],
  );
  await s.reviewResult(users.school, result.id, {
    status: "approved",
    reason: "数量及证明已核实",
  });
  assert.deepEqual(await overdue(), []);
  await assert.rejects(() => s.stats(users.student), { status: 403 });
});

test("旧物草稿、提交单与预约分离，旧物照片可选", async (t) => {
  const { s, users } = await fixture(t);
  const d = await s.createDonation(users.student, {
    draft: true,
    title: "未填完",
    photos: [],
  });
  assert.equal(d.status, "draft");
  await s.donationAction(users.student, d.id, "save", {
    draft: true,
    title: "继续草稿",
    photos: [],
  });
  const submitted = await s.donationAction(users.student, d.id, "submit", {
    title: "教材",
    category: "书籍教材",
    quantity: 2,
    description: "完整教材",
    preference: "优先共享",
    photos: [],
    campus: "四平路校区",
  });
  assert.equal(submitted.status, "submitted");
  assert.equal(submitted.appointment, null);
});
test("上门任务必须由学校分配，回收员只能处理自己的任务", async (t) => {
  const { s, users, newDonation, appointment } = await fixture(t);
  const d = await newDonation();
  await s.donationAction(users.student, d.id, "book", appointment);
  await assert.rejects(
    () => s.donationAction(users.collector, d.id, "claim"),
    /分配给自己/,
  );
  await s.donationAction(users.school, d.id, "assign", { collectorId: 2 });
  await s.donationAction(users.collector, d.id, "decline", {
    reason: "时间无法安排",
  });
  assert.equal(
    (await s.donations(users.student))[0].status,
    "assignment_rejected",
  );
  await s.donationAction(users.school, d.id, "assign", { collectorId: 2 });
  await s.donationAction(users.collector, d.id, "claim");
  assert.equal(
    (await s.donations(users.student))[0].collector_name,
    users.collector.name,
  );
});
test("固定投放不派上门单，点位范围、开放时间和停用校验", async (t) => {
  const { s, users, newDonation, appointment, db } = await fixture(t);
  const d = await newDonation();
  await assert.rejects(
    () =>
      s.donationAction(users.student, d.id, "book", {
        ...appointment,
        method: "定点回收",
        pointId: 1,
        appointment: "2026-10-20T14:00:00Z",
      }),
    /开放时间/,
  );
  await s.donationAction(users.student, d.id, "book", {
    ...appointment,
    method: "定点回收",
    pointId: 1,
  });
  await assert.rejects(
    () => s.donationAction(users.school, d.id, "assign", { collectorId: 2 }),
    /固定投放不派单/,
  );
  await s.donationAction(users.collector, d.id, "handover", {
    quantity: 2,
    weight: 1,
    photos: [PNG],
  });
  assert.equal(
    (await s.donations(users.student))[0].status,
    "awaiting_confirmation",
  );
  await db.run("UPDATE collection_points SET enabled=0 WHERE id=1");
  const other = await newDonation();
  await assert.rejects(
    () =>
      s.donationAction(users.student, other.id, "book", {
        ...appointment,
        method: "定点回收",
        pointId: 1,
      }),
    /已停用/,
  );
});
test("已接单改约双向确认：确认前和拒绝后原安排有效", async (t) => {
  const { s, users, newDonation, appointment, db } = await fixture(t);
  const d = await newDonation();
  await s.donationAction(users.student, d.id, "book", appointment);
  await s.donationAction(users.school, d.id, "assign", { collectorId: 2 });
  await s.donationAction(users.collector, d.id, "claim");
  const next = {
    ...appointment,
    appointment: "2026-10-21T02:00:00.000Z",
    reason: "有课程安排",
  };
  await s.donationAction(users.student, d.id, "reschedule", next);
  assert.equal(
    (await db.get("SELECT appointment FROM donations WHERE id=?", [d.id]))
      .appointment,
    appointment.appointment,
  );
  await assert.rejects(
    () =>
      s.donationAction(users.student, d.id, "decide-change", { accept: true }),
    /另一方/,
  );
  await s.donationAction(users.collector, d.id, "decide-change", {
    accept: false,
  });
  assert.equal(
    (await db.get("SELECT appointment FROM donations WHERE id=?", [d.id]))
      .appointment,
    appointment.appointment,
  );
  await s.donationAction(users.collector, d.id, "reschedule", next);
  await s.donationAction(users.student, d.id, "decide-change", {
    accept: true,
  });
  assert.equal(
    (await db.get("SELECT appointment FROM donations WHERE id=?", [d.id]))
      .appointment,
    next.appointment,
  );
});
test("交接完成前可取消，无旧版两小时限制，交接后不可直接取消", async (t) => {
  const { s, users, newDonation, appointment, advance, collected } =
    await fixture(t);
  const d = await newDonation();
  await s.donationAction(users.student, d.id, "book", appointment);
  advance(23.5);
  await s.donationAction(users.student, d.id, "cancel", { reason: "计划改变" });
  assert.equal((await s.donations(users.student))[0].status, "cancelled");
  const done = await collected();
  await assert.rejects(
    () =>
      s.donationAction(users.student, done.id, "cancel", {
        reason: "交接后取消",
      }),
    /交接完成前/,
  );
});
test("确认交接不发积分，分类后按当时生效的规则版本发一次", async (t) => {
  const { s, users, collected, db } = await fixture(t);
  const d = await collected();
  assert.equal((await s.ledger(users.student)).total, 120);
  const settings = await s.bootstrap(users.school);
  await s.updateSettings(users.school, {
    reservationHours: 48,
    complaintDays: 3,
    rules: settings.settings.rules.map((r) => ({
      category: r.category,
      basis: r.category === "书籍教材" ? "weight" : "quantity",
      rate: r.category === "书籍教材" ? 7 : 10,
    })),
  });
  await s.donationAction(users.collector, d.id, "classify", {
    classification: "可再利用",
  });
  assert.equal((await s.ledger(users.student)).total, 130);
  const saved = await db.get("SELECT * FROM donations WHERE id=?", [d.id]);
  assert.equal(JSON.parse(saved.rule_snapshot).version, 2);
  await assert.rejects(
    () =>
      s.donationAction(users.collector, d.id, "classify", {
        classification: "可再利用",
      }),
    /不可重复/,
  );
  assert.equal((await s.ledger(users.student)).total, 130);
});
test("分类必须在双方确认后，交接差异可退回重填，积分不会提前到账", async (t) => {
  const { s, users, newDonation, appointment } = await fixture(t);
  const d = await newDonation();
  await s.donationAction(users.student, d.id, "book", appointment);
  await s.donationAction(users.school, d.id, "assign", { collectorId: 2 });
  await s.donationAction(users.collector, d.id, "claim");
  await assert.rejects(
    () =>
      s.donationAction(users.collector, d.id, "classify", {
        classification: "可再利用",
      }),
    /双方确认/,
  );
  await assert.rejects(
    () =>
      s.donationAction(users.collector, d.id, "handover", {
        quantity: 1,
        weight: 1,
        photos: [PNG],
      }),
    /差异/,
  );
  await s.donationAction(users.collector, d.id, "handover", {
    quantity: 1,
    weight: 1,
    photos: [PNG],
    note: "另一本破损不接收",
  });
  await s.donationAction(users.student, d.id, "dispute", {
    reason: "请核对重量",
  });
  await s.donationAction(users.collector, d.id, "handover", {
    quantity: 1,
    weight: 0.8,
    photos: [PNG],
    note: "复核数量一本",
  });
  await s.donationAction(users.student, d.id, "confirm");
  await s.donationAction(users.collector, d.id, "classify", {
    classification: "适合捐赠",
  });
  assert.equal((await s.ledger(users.student)).total, 130);
});
test("交接异常由学校决定继续或终止，处理前不能继续交接", async (t) => {
  const { s, users, newDonation, appointment } = await fixture(t);
  const d = await newDonation();
  await s.donationAction(users.student, d.id, "book", {
    ...appointment,
    method: "定点回收",
    pointId: 1,
  });
  await s.donationAction(users.collector, d.id, "issue", {
    reason: "物品与描述不符",
    photos: [PNG],
  });
  await assert.rejects(
    () =>
      s.donationAction(users.collector, d.id, "handover", {
        quantity: 2,
        weight: 1,
        photos: [PNG],
      }),
    /异常尚未/,
  );
  const issue = (await s.handoverIssues(users.school))[0];
  await s.resolveIssue(users.school, issue.id, {
    decision: "continue",
    response: "双方已核对，可以继续",
  });
  await s.donationAction(users.collector, d.id, "handover", {
    quantity: 2,
    weight: 1,
    photos: [PNG],
  });
});
test("学校按同方向合批，禁止重复合批；未认领可纠正，认领后禁止直接改", async (t) => {
  const { s, users, classified } = await fixture(t);
  const one = await classified(),
    two = await classified();
  const b = await s.createBatch(users.school, {
    title: "合并教材",
    route: "公益",
    requirements: "完整",
    donationIds: [one.id, two.id],
  });
  assert.equal(b.quantity, 4);
  await assert.rejects(
    () =>
      s.createBatch(users.school, {
        title: "重复",
        route: "公益",
        requirements: "完整",
        donationIds: [one.id],
      }),
    /其他有效批次/,
  );
  await s.batchAction(users.school, b.id, "edit", {
    title: "纠正分组",
    route: "公益",
    requirements: "完整",
    donationIds: [one.id],
  });
  await s.batchAction(users.school, b.id, "publish");
  await s.batchAction(users.partner, b.id, "claim");
  await assert.rejects(
    () =>
      s.batchAction(users.school, b.id, "edit", {
        title: "认领后改",
        route: "公益",
        requirements: "完整",
        donationIds: [two.id],
      }),
    /认领后/,
  );
});
test("机构按接收范围认领，重复认领失败，暂停合作不能办理业务", async (t) => {
  const { s, users, published, db } = await fixture(t);
  const { b } = await published();
  await db.run("UPDATE institution_profiles SET categories=? WHERE user_id=3", [
    JSON.stringify(["生活用品"]),
  ]);
  await assert.rejects(
    () => s.batchAction(users.partner, b.id, "claim"),
    /接收范围/,
  );
  await db.run("UPDATE institution_profiles SET categories=? WHERE user_id=3", [
    JSON.stringify(["书籍教材"]),
  ]);
  await s.batchAction(users.partner, b.id, "claim");
  await assert.rejects(
    () => s.batchAction(users.partner, b.id, "claim"),
    /已被认领/,
  );
  await db.run("UPDATE institution_profiles SET active=0 WHERE user_id=3");
  await assert.rejects(
    () => s.batchAction(users.partner, b.id, "receive", { quantity: 2 }),
    /合作已暂停/,
  );
  assert.equal((await s.batches(users.partner)).length, 1);
});
test("接收差异核实前不允许处理，学校核实后须重新核对接收", async (t) => {
  const { s, users, published, resultInput } = await fixture(t);
  const { b } = await published();
  await s.batchAction(users.partner, b.id, "claim");
  await s.batchAction(users.partner, b.id, "receipt-issue", {
    reason: "少一件",
  });
  await assert.rejects(
    () => s.batchAction(users.partner, b.id, "process", resultInput),
    /差异已核实/,
  );
  await s.batchAction(users.school, b.id, "resolve-receipt", {
    decision: "continue",
    reason: "已补齐并核对",
  });
  await s.batchAction(users.partner, b.id, "receive", { quantity: 2 });
  assert.equal((await s.batches(users.partner))[0].status, "received");
});
test("机构结果审核前不可向师生披露证明，驳回重交保留旧修订", async (t) => {
  const { s, users, received, resultInput, db } = await fixture(t);
  const { d, b } = await received();
  await s.batchAction(users.partner, b.id, "process", resultInput);
  assert.equal(
    (await s.donations(users.student)).find((x) => x.id === d.id).result,
    null,
  );
  const first = await db.get("SELECT * FROM process_results WHERE batch_id=?", [
    b.id,
  ]);
  await s.reviewResult(users.school, first.id, {
    status: "rejected",
    reason: "补充清晰证明",
  });
  await s.batchAction(users.partner, b.id, "process", {
    ...resultInput,
    result: "已补充清晰证明并整理",
  });
  const history = await s.resultHistory(users.school, b.id);
  assert.equal(history.length, 2);
  assert.equal(history[1].status, "rejected");
  await s.reviewResult(users.school, history[0].id, {
    status: "approved",
    reason: "证明完整",
  });
  assert.match(
    (await s.donations(users.student)).find((x) => x.id === d.id).result,
    /已补充/,
  );
});
test("处理补充证明仍须审核，原审核结果与积分保留", async (t) => {
  const { s, users, processed, db } = await fixture(t);
  const { b } = await processed();
  await s.batchAction(users.partner, b.id, "supplement", {
    note: "补充证明页",
    proofs: [PNG],
  });
  const rows = await s.resultHistory(users.school, b.id);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].status, "pending");
  assert.equal(rows[1].status, "approved");
  assert.equal((await s.ledger(users.student)).total, 140);
});
test("公益上架来源须在库、可用、处理完成且经审核，禁止维修未完成或已捐出", async (t) => {
  const { s, users, received, resultInput, listingInput, db } =
    await fixture(t);
  const { b } = await received();
  await s.batchAction(users.partner, b.id, "process", {
    ...resultInput,
    stockState: "donated",
    usable: false,
    inventoryQuantity: 0,
    method: "捐赠",
  });
  const r = await db.get("SELECT * FROM process_results WHERE batch_id=?", [
    b.id,
  ]);
  await s.reviewResult(users.school, r.id, {
    status: "approved",
    reason: "对外捐赠证明完整",
  });
  await assert.rejects(
    () => s.createListing(users.partner, { ...listingInput, batchId: b.id }),
    /已捐出/,
  );
});
test("公益物品退回可修改重交，旧资料和驳回理由保留", async (t) => {
  const { s, users, processed, listingInput, db } = await fixture(t);
  const { b } = await processed();
  const l = await s.createListing(users.partner, {
    ...listingInput,
    batchId: b.id,
  });
  await s.reviewListing(users.school, l.id, {
    status: "rejected",
    reason: "成色说明不全",
  });
  await s.editListing(users.partner, l.id, {
    ...listingInput,
    condition: "八成新，已检查灯头",
  });
  assert.equal(
    (await db.get("SELECT status FROM listings WHERE id=?", [l.id])).status,
    "pending",
  );
  assert.equal(
    (
      await db.get(
        "SELECT COUNT(*) AS n FROM listing_revisions WHERE listing_id=?",
        [l.id],
      )
    ).n,
    1,
  );
});
test("预约冻结积分，领取时才扣除；每人限额与实物库存守恒", async (t) => {
  const { s, users, listed, db } = await fixture(t);
  const { l } = await listed();
  const r = await s.reserve(users.student2, { listingId: l.id, quantity: 1 });
  let points = await s.ledger(users.student2);
  assert.deepEqual([points.total, points.frozen, points.balance], [80, 20, 60]);
  let stock = await db.get("SELECT * FROM listings WHERE id=?", [l.id]);
  assert.deepEqual([stock.total, stock.available, stock.reserved], [2, 1, 1]);
  await assert.rejects(() => s.redeem(users.partner, { code: r.code }), /权限/);
  await s.redeem(users.school, { code: r.code });
  points = await s.ledger(users.student2);
  assert.deepEqual([points.total, points.frozen, points.balance], [60, 0, 60]);
  stock = await db.get("SELECT * FROM listings WHERE id=?", [l.id]);
  assert.deepEqual([stock.total, stock.available, stock.reserved], [1, 1, 0]);
  await assert.rejects(
    () => s.redeem(users.school, { code: r.code }),
    /已领取/,
  );
});
test("取消与逾期仅解冻一次，不改变到账余额，并释放预留物品", async (t) => {
  const { s, users, listed, advance, db } = await fixture(t);
  const { l } = await listed();
  const r = await s.reserve(users.student2, { listingId: l.id, quantity: 1 });
  await s.cancelReservation(users.student2, r.id);
  await assert.rejects(
    () => s.cancelReservation(users.student2, r.id),
    /已处理/,
  );
  let p = await s.ledger(users.student2);
  assert.deepEqual([p.total, p.frozen, p.balance], [80, 0, 80]);
  const next = await s.reserve(users.student2, {
    listingId: l.id,
    quantity: 1,
  });
  advance(49);
  await s.expire();
  await s.expire();
  p = await s.ledger(users.student2);
  assert.deepEqual([p.total, p.frozen, p.balance], [80, 0, 80]);
  assert.equal(
    (await db.get("SELECT available FROM listings WHERE id=?", [l.id]))
      .available,
    2,
  );
  assert.equal(
    (await db.get("SELECT status FROM reservations WHERE id=?", [next.id]))
      .status,
    "expired",
  );
});
test("并发结束预约：取消与核销只有一个成功，库存和流水对应终态", async (t) => {
  const { s, users, listed, db } = await fixture(t);
  const { l } = await listed();
  const r = await s.reserve(users.student2, { listingId: l.id, quantity: 1 });

  const results = await Promise.allSettled([
    s.cancelReservation(users.student2, r.id),
    s.redeem(users.school, { code: r.code }),
  ]);

  assert.equal(
    results.filter((result) => result.status === "fulfilled").length,
    1,
  );
  assert.equal(
    results.find((result) => result.status === "rejected").reason.status,
    409,
  );
  const redeemed = results[1].status === "fulfilled";
  const reservation = await db.get(
    "SELECT status FROM reservations WHERE id=?",
    [r.id],
  );
  assert.equal(reservation.status, redeemed ? "redeemed" : "cancelled");

  const stock = await db.get("SELECT * FROM listings WHERE id=?", [l.id]);
  assert.deepEqual(
    [stock.total, stock.available, stock.reserved],
    redeemed ? [1, 1, 0] : [2, 2, 0],
  );
  const account = await s.ledger(users.student2);
  assert.deepEqual(
    [account.total, account.frozen, account.balance],
    redeemed ? [60, 0, 60] : [80, 0, 80],
  );
  const entries = account.entries.filter((entry) =>
    entry.source.startsWith(`reservation:${r.id}:`),
  );
  assert.deepEqual(
    entries.map((entry) => [entry.source, entry.delta]),
    [
      [
        `reservation:${r.id}:${redeemed ? "debit" : "release"}`,
        redeemed ? -20 : 0,
      ],
      [`reservation:${r.id}:hold`, 0],
    ],
  );
});
test("并发结束预约：取消遇到到期，只解冻和返还库存一次", async (t) => {
  const { s, users, listed, advance, db } = await fixture(t);
  const { l } = await listed();
  const r = await s.reserve(users.student2, { listingId: l.id, quantity: 1 });
  advance(49);

  await Promise.all([
    s.expire(),
    assert.rejects(() => s.cancelReservation(users.student2, r.id), {
      status: 409,
    }),
  ]);

  const reservation = await db.get(
    "SELECT status FROM reservations WHERE id=?",
    [r.id],
  );
  assert.equal(reservation.status, "expired");
  const stock = await db.get("SELECT * FROM listings WHERE id=?", [l.id]);
  assert.deepEqual([stock.total, stock.available, stock.reserved], [2, 2, 0]);
  const account = await s.ledger(users.student2);
  assert.deepEqual(
    [account.total, account.frozen, account.balance],
    [80, 0, 80],
  );
  const entries = account.entries.filter((entry) =>
    entry.source.startsWith(`reservation:${r.id}:`),
  );
  assert.deepEqual(
    entries.map((entry) => [entry.source, entry.delta]),
    [
      [`reservation:${r.id}:release`, 0],
      [`reservation:${r.id}:hold`, 0],
    ],
  );
});
test("每人累计限额包含已领取数量，全部领完自动下架", async (t) => {
  const { s, users, listed, db } = await fixture(t);
  const { l } = await listed();
  const r = await s.reserve(users.student2, { listingId: l.id, quantity: 2 });
  await s.redeem(users.school, { code: r.code });
  const stock = await db.get("SELECT * FROM listings WHERE id=?", [l.id]);
  assert.equal(stock.total, 0);
  assert.equal(stock.status, "sold_out");
  assert.ok(!(await s.listings(users.student)).some((x) => x.id === l.id));
});
test("重复预约、积分和库存不足均不会产生额外冻结或扣减", async (t) => {
  const { s, users, listed, db } = await fixture(t);
  const { l } = await listed();
  await assert.rejects(
    () => s.reserve(users.student2, { listingId: l.id, quantity: 3 }),
    /库存不足/,
  );
  await db.run("UPDATE listings SET points=1000 WHERE id=?", [l.id]);
  await assert.rejects(
    () => s.reserve(users.student2, { listingId: l.id, quantity: 1 }),
    /积分不足/,
  );
  await db.run("UPDATE listings SET points=20 WHERE id=?", [l.id]);
  await s.reserve(users.student2, { listingId: l.id, quantity: 1 });
  await assert.rejects(
    () => s.reserve(users.student2, { listingId: l.id, quantity: 1 }),
    /重复提交/,
  );
  assert.equal((await s.ledger(users.student2)).frozen, 20);
});
test("已领取数量在下架后仍占批次分配额，不得重复发布", async (t) => {
  const { s, users, listed, listingInput } = await fixture(t);
  const { b, l } = await listed();
  const r = await s.reserve(users.student2, { listingId: l.id, quantity: 1 });
  await s.redeem(users.school, { code: r.code });
  await s.withdrawListing(users.school, l.id, { reason: "剩余物品重新整理" });
  await assert.rejects(
    () => s.createListing(users.partner, { ...listingInput, batchId: b.id }),
    /超过批次/,
  );
  await s.createListing(users.partner, {
    ...listingInput,
    batchId: b.id,
    quantity: 1,
  });
});
test("投诉补充与授权隔离，学校答复不结案，复核保留原答复并由用户确认", async (t) => {
  const { s, users, newDonation } = await fixture(t);
  const d = await newDonation();
  const complaint = await s.createComplaint(users.student, {
    targetType: "donation",
    targetId: d.id,
    problemType: "预约安排",
    subject: "需要协助",
    content: "希望确认办理安排",
    expected: "请安排工作人员",
    evidence: [],
  });
  assert.equal((await s.complaints(users.student2)).length, 0);
  await assert.rejects(
    () =>
      s.complaintAction(users.student2, complaint.id, "supplement", {
        content: "越权",
      }),
    /仅限投诉人/,
  );
  await s.complaintAction(users.school, complaint.id, "authorize", {
    userId: 2,
  });
  await s.complaintAction(users.collector, complaint.id, "supplement", {
    content: "已了解情况",
    photos: [PNG],
  });
  await s.complaintAction(users.school, complaint.id, "resolve", {
    reason: "核对订单安排",
    response: "已联系点位",
  });
  assert.equal(
    (await s.complaints(users.student))[0].status,
    "awaiting_confirmation",
  );
  await s.complaintAction(users.student, complaint.id, "appeal", {
    reason: "仍未收到联系",
  });
  await s.complaintAction(users.school, complaint.id, "resolve", {
    reason: "再次核实联系记录",
    response: "已重新安排",
  });
  await s.complaintAction(users.student, complaint.id, "confirm", {});
  const result = (await s.complaints(users.student))[0];
  assert.equal(result.status, "closed");
  assert.ok(result.confirmed_at);
  assert.equal(
    result.messages.filter((m) => m.kind.includes("resolution")).length,
    2,
  );
});
test("积分规则新版本不追溯已发积分，投诉更正有来源且防重复", async (t) => {
  const { s, users, classified } = await fixture(t);
  const d = await classified(),
    before = (await s.ledger(users.student)).total;
  const boot = await s.bootstrap(users.school);
  await s.updateSettings(users.school, {
    reservationHours: 24,
    complaintDays: 3,
    rules: boot.settings.rules.map((r) => ({ ...r, rate: 99 })),
  });
  assert.equal((await s.ledger(users.student)).total, before);
  const c = await s.createComplaint(users.student, {
    targetType: "donation",
    targetId: d.id,
    problemType: "积分问题",
    subject: "积分核实",
    content: "请核对奖励",
    expected: "补发差额",
    evidence: [],
  });
  const input = {
    delta: 5,
    reason: "核实应补发",
    operationId: "unique-operation-1",
  };
  await s.complaintAction(users.school, c.id, "adjust-points", input);
  await s.complaintAction(users.school, c.id, "adjust-points", input);
  assert.equal((await s.ledger(users.student)).total, before + 5);
});
test("活动记录、参与证明与个人资料保存，成员不能自提权", async (t) => {
  const { s, users, classified } = await fixture(t);
  await classified();
  const a = await s.recordActivity(users.school, {
    username: "student",
    activityCode: "ACT-001",
    title: "公益整理",
    points: 15,
    note: "签到及整理记录核实",
    proofs: [PNG],
  });
  await assert.rejects(
    () =>
      s.recordActivity(users.school, {
        username: "student",
        activityCode: "ACT-001",
        title: "重复",
        points: 15,
        note: "签到核实",
        proofs: [PNG],
      }),
    /不可重复/,
  );
  assert.equal((await s.certificate(users.student)).activities, 1);
  await s.voidActivity(users.school, a.id, { reason: "核实误记" });
  await s.updateProfile(users.student, {
    name: "林同学",
    campus: "嘉定校区",
    contact: "站内联系",
  });
  await assert.rejects(
    () => s.updateProfile(users.student, { role: "admin" }),
    /不能修改账号身份/,
  );
});
test("学校按时间和机构查询来源明细及分类重量，非法筛选拒绝", async (t) => {
  const f = await fixture(t),
    { s, users } = f,
    first = await f.received();
  f.advance(24);
  const later = await f.newDonation();
  const filtered = await s.stats(users.school, {
    from: "2026-10-19T00:00:00Z",
    to: "2026-10-19T23:59:59Z",
    institutionId: 3,
  });
  assert.deepEqual(
    filtered.records.map((r) => r.id),
    [first.d.id],
  );
  assert.equal(filtered.categories[0].quantity, 2);
  assert.equal(Number(filtered.categories[0].weight), 1.5);
  assert.equal(
    (await s.stats(users.school, { from: "2026-10-20T00:00:00Z" })).records[0]
      .id,
    later.id,
  );
  await assert.rejects(
    () => s.stats(users.school, { institutionId: "bad" }),
    /机构编号/,
  );
  await assert.rejects(() => s.stats(users.student), { status: 403 });
});
