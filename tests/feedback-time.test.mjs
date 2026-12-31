import test from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./helpers.mjs";
import { localDate, processTimeForMinute, timelineDetail, when } from "../public/core.js";

for (const delay of [0, 60]) {
  test(`机构接收后 ${delay} 秒打开表单，默认时间可提交且不能提前登记`, async (t) => {
    const f = await fixture(t);
    const { s, users, db } = f;
    f.advance(25321 / 3600000);
    const { b } = await f.received();
    const batch = (await s.batches(users.partner)).find((item) => item.id === b.id);
    assert.equal(batch.received_at, "2026-10-19T02:00:25.321Z");
    const submit = (value) =>
      s.batchAction(users.partner, b.id, "process", {
        ...f.resultInput,
        processTime: processTimeForMinute(new Date(value).toISOString(), batch.received_at),
      });
    await assert.rejects(submit("2026-10-19T01:59:00Z"), /不能早于机构接收/);
    const opened = f.advance(delay / 3600);
    const value = localDate(opened);
    f.advance(1 / 60);
    await submit(value);
    const rows = await db.all("SELECT process_time FROM process_results WHERE batch_id=?", [b.id]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].process_time, delay ? "2026-10-19T02:01:00.000Z" : batch.received_at);
  });
}

test("定点预约详情与履历按北京时间显示，兼容已有记录", async (t) => {
  const f = await fixture(t);
  const student = f.users.student;
  const d = await f.newDonation();
  const booked = await f.s.donationAction(student, d.id, "book", {
    ...f.appointment, method: "定点回收", pointId: 1,
    appointment: "2026-12-17T02:00:00.000Z",
  });
  const event = (await f.s.timeline(student, d.id)).find((e) => e.action === "booked");
  assert.equal(when(booked.appointment), "12月17日 周四 10:00");
  assert.equal(timelineDetail(event), `定点回收 · ${when(booked.appointment)} · ${booked.location}`);
  const detail = "上门回收 · 2026-12-16T16:05:00.000Z · 一楼 · 东门";
  assert.equal(timelineDetail({ action: "booked", detail }), "上门回收 · 12月17日 周四 00:05 · 一楼 · 东门");
  assert.equal(timelineDetail({ action: "cancelled", detail }), detail);
});
