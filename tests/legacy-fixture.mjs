import { DatabaseSync } from "node:sqlite";
import { PNG } from "./helpers.mjs";
// Representative v0.1 rows; no dependency on a developer's runtime database.
export function legacyFixture(path, users) {
  const d = new DatabaseSync(path),
    now = "2026-10-19T02:00:00.000Z";
  const data = {
    users: Object.values(users),
    settings: [
      { key: "pointsPerItem", value: "10" },
      { key: "reservationHours", value: "48" },
    ],
    donations: [
      {
        id: 1,
        user_id: 1,
        title: "旧版教材",
        category: "书籍教材",
        quantity: 3,
        description: "完整教材",
        photos: "[]",
        preference: "优先共享",
        method: "上门回收",
        campus: "四平路校区",
        location: "服务站",
        appointment: "2026-10-21T02:00:00.000Z",
        contact: "站内联系",
        status: "processed",
        collector_id: 2,
        actual_quantity: 3,
        weight: 1.5,
        handover_photos: JSON.stringify([PNG]),
        route: "共享",
        institution_id: 3,
        note: "",
        reward_points: 30,
        reward_stage: "handover",
        reward_rate: 10,
        created_at: now,
        updated_at: now,
      },
    ],
    batches: [
      {
        id: 1,
        donation_id: 1,
        institution_id: 3,
        quantity: 3,
        route: "共享",
        status: "processed",
        receive_note: "",
        process_method: "共享",
        result: "旧版已处理结果",
        proofs: JSON.stringify([PNG]),
        received_at: now,
        processed_at: now,
        created_at: now,
      },
    ],
    listings: [
      {
        id: 1,
        publisher_id: 4,
        batch_id: null,
        title: "共享教材",
        category: "书籍教材",
        description: "可用教材",
        photos: "[]",
        total: 12,
        available: 11,
        points: 20,
        campus: "四平路校区",
        pickup: "服务站",
        status: "approved",
        review_note: "",
        created_at: now,
      },
    ],
    reservations: [
      {
        id: 1,
        user_id: 1,
        listing_id: 1,
        quantity: 1,
        cost: 20,
        code: "LEGACY-RESERVATION",
        status: "reserved",
        expires_at: "2026-10-25T02:00:00.000Z",
        created_at: now,
        redeemed_at: null,
      },
    ],
    ledger: [
      {
        id: 1,
        user_id: 1,
        delta: 120,
        reason: "旧版初始积分",
        source: "demo:1",
        created_at: now,
      },
      {
        id: 2,
        user_id: 1,
        delta: 30,
        reason: "旧版回收计分",
        source: "donation:1:reward",
        created_at: now,
      },
      {
        id: 3,
        user_id: 1,
        delta: -20,
        reason: "旧版预约预扣",
        source: "reservation:1:debit",
        created_at: now,
      },
    ],
  };
  data.donations.push({
    ...data.donations[0],
    id: 2,
    user_id: 6,
    status: "voided",
  });
  data.ledger.push(
    {
      id: 4,
      user_id: 6,
      delta: 30,
      reason: "历史奖励",
      source: "donation:2:reward",
      created_at: now,
    },
    {
      id: 5,
      user_id: 6,
      delta: -30,
      reason: "历史撤销",
      source: "donation:2:reversal",
      created_at: now,
    },
  );
  for (const [table, rows] of Object.entries(data)) {
    const keys = Object.keys(rows[0]);
    d.exec(
      `CREATE TABLE ${table} (${keys.map((k) => '"' + k + '"').join(",")})`,
    );
    const insert = d.prepare(
      `INSERT INTO ${table} VALUES(${keys.map(() => "?").join(",")})`,
    );
    for (const row of rows) insert.run(...keys.map((k) => row[k] ?? null));
  }
  d.close();
}
