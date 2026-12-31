import { DatabaseSync } from "node:sqlite";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { openDatabase } from "./db.mjs";
import { assertEmpty, columns, insertRows } from "./backup.mjs";
import { createFiles } from "./files.mjs";
import { createService } from "./service.mjs";
import { CATEGORIES } from "./domain.mjs";

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
export async function migrateLegacy({
  source,
  databaseUrl,
  uploadsDirectory = "./data/uploads",
}) {
  const before = hash(await readFile(source));
  const old = new DatabaseSync(source, { readOnly: true });
  const names = new Set(
    old
      .prepare("SELECT name FROM sqlite_master WHERE type='table'")
      .all()
      .map((r) => r.name),
  );
  for (const t of [
    "users",
    "donations",
    "batches",
    "listings",
    "reservations",
    "ledger",
  ])
    if (!names.has(t)) throw new Error("不是受支持的 v0.1 数据库");
  const read = (t) =>
    names.has(t) ? old.prepare("SELECT * FROM " + t).all() : [];
  const db = await openDatabase(databaseUrl),
    files = createFiles(db, { directory: uploadsDirectory });
  const stamp = new Date().toISOString(),
    summary = {
      sourceSha256: before,
      counts: {},
      notes: [
        "旧登录会话失效",
        "机构合作暂停，需学校核验资料后启用",
        "旧处理结果转为待学校审核，历史积分不重算",
      ],
    };
  try {
    await assertEmpty(db);
    await db.tx(async () => {
      async function put(table, rows) {
        const keys = await columns(db, table);
        await insertRows(
          db,
          table,
          rows.map((r) =>
            Object.fromEntries(
              Object.entries(r).filter(([k]) => keys.includes(k)),
            ),
          ),
        );
        summary.counts[table] = (summary.counts[table] || 0) + rows.length;
      }
      const users = read("users");
      await put("users", users);
      const staff = users
        .filter((u) => u.role === "collector")
        .map((u) => u.id);
      const school =
        users.find((u) => u.role === "school")?.id ||
        users.find((u) => u.role === "admin")?.id ||
        users[0]?.id;
      for (const u of users.filter((u) => u.role === "institution"))
        await put("institution_profiles", [
          {
            user_id: u.id,
            contact: u.contact || "迁移后待补充",
            categories: JSON.stringify(CATEGORIES),
            qualification: "v0.1 迁移：待学校补齐并核验资格",
            active: 0,
          },
        ]);
      const photos = async (owner, raw) =>
        JSON.stringify(
          await files.validate(
            { id: owner, role: "school" },
            JSON.parse(raw || "[]"),
          ),
        );
      const pointFor = new Map();
      for (const d of read("donations"))
        if (d.method === "定点回收") {
          const key = d.campus + "|" + d.location;
          if (!pointFor.has(key)) {
            const { id } = await db.run(
              "INSERT INTO collection_points(name,campus,location,contact,hours,categories,staff_ids,enabled,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
              [
                "迁移点位（待学校核验）",
                d.campus,
                d.location,
                d.contact || "待核验",
                "09:00–18:00",
                JSON.stringify(CATEGORIES),
                JSON.stringify(staff),
                0,
                stamp,
              ],
            );
            pointFor.set(key, id);
          }
        }
      const route = (r) =>
        ["共享", "捐赠", "公益"].includes(r)
          ? "公益"
          : r === "维修"
            ? "维修"
            : "材料回收";
      const classification = (r) =>
        r === "维修"
          ? "需要维修"
          : ["回收", "专业回收", "材料回收"].includes(r)
            ? "材料回收"
            : r === "捐赠"
              ? "适合捐赠"
              : "可再利用";
      const donations = read("donations");
      for (const d of donations) {
        const confirmed =
          ["collected", "received", "processed", "transferred"].includes(
            d.status,
          ) || d.reward_points > 0;
        const statuses = {
          pending: "pending",
          accepted: "accepted",
          awaiting_confirmation: "awaiting_confirmation",
          cancelled: "cancelled",
          rejected: "terminated",
          exception: "accepted",
          voided: "voided",
        };
        const mapped = {
          ...d,
          photos: await photos(d.user_id, d.photos),
          handover_photos: await photos(
            d.collector_id || d.user_id,
            d.handover_photos,
          ),
          status: ["voided", "cancelled", "rejected"].includes(d.status)
            ? statuses[d.status]
            : confirmed
              ? "classified"
              : statuses[d.status] || "submitted",
          point_id:
            d.method === "定点回收"
              ? pointFor.get(d.campus + "|" + d.location)
              : null,
          route: confirmed ? route(d.route) : null,
          classification: confirmed ? classification(d.route) : null,
          confirmed_at: confirmed ? d.updated_at : null,
          classified_at: confirmed ? d.updated_at : null,
          rule_snapshot: confirmed
            ? JSON.stringify({
                version: 0,
                legacy: true,
                rate: d.reward_rate || 10,
                basis: "quantity",
                points: d.reward_points,
                note: "v0.1 已入账历史，保留旧规则，不再次计分",
              })
            : null,
        };
        if (mapped.status === "pending" && d.method === "定点回收")
          mapped.status = "pending_fixed";
        await put("donations", [mapped]);
      }
      const results = new Map();
      for (const b of read("batches")) {
        const source = donations.find((d) => d.id === b.donation_id),
          processed = b.status === "processed";
        const status = processed
          ? "received"
          : b.status === "received"
            ? "received"
            : ["rejected", "cancelled"].includes(b.status)
              ? "terminated"
              : "claimed";
        await put("batches", [
          {
            id: b.id,
            title: "迁移历史批次 #" + b.id,
            route: route(b.route),
            status,
            institution_id: b.institution_id,
            quantity: b.quantity,
            weight: source?.weight || 0,
            requirements: "v0.1 历史来源，学校复核原清单",
            receive_note: b.receive_note,
            created_at: b.created_at,
            received_at: b.received_at,
          },
        ]);
        await db.run(
          "INSERT INTO batch_items(batch_id,donation_id,active) VALUES(?,?,?)",
          [b.id, b.donation_id, status === "terminated" ? 0 : 1],
        );
        if (processed) {
          const { id } = await db.run(
            "INSERT INTO process_results(batch_id,institution_id,revision,progress,quantity,process_time,method,result,proofs,stock_state,usable,inventory_quantity,status,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            [
              b.id,
              b.institution_id,
              1,
              "completed",
              b.quantity,
              b.processed_at || b.created_at,
              ["共享", "捐赠", "维修", "材料回收"].includes(b.process_method)
                ? b.process_method
                : "材料回收",
              b.result || "待核验旧处理结果",
              await photos(b.institution_id, b.proofs),
              "donated",
              0,
              0,
              "pending",
              stamp,
            ],
          );
          results.set(b.id, id);
        }
      }
      const reservations = read("reservations"),
        listings = read("listings");
      for (const l of listings) {
        const held = reservations
          .filter((r) => r.listing_id === l.id && r.status === "reserved")
          .reduce((n, r) => n + r.quantity, 0);
        // The new total is physical stock remaining; old total was the initial stock.
        const total = l.available + held;
        const end = reservations
          .filter((r) => r.listing_id === l.id)
          .reduce(
            (max, r) => (r.expires_at > max ? r.expires_at : max),
            new Date(Date.now() + 30 * 86400000).toISOString(),
          );
        await put("listings", [
          {
            ...l,
            result_id: results.get(l.batch_id) || null,
            photos: await photos(l.publisher_id, l.photos),
            total,
            reserved: held,
            item_condition: "迁移资料：成色待学校现场复核",
            pickup_start: l.created_at,
            pickup_end: end,
            per_person_limit: Math.max(
              2,
              ...reservations
                .filter((r) => r.listing_id === l.id)
                .map((r) => r.quantity),
            ),
            stock_state: "in_stock",
            usable: 1,
            status: l.status === "approved" ? "pending" : l.status,
            review_note:
              "v0.1 迁移后须按新规格重新审核成色、库存、领取期及来源；旧预约保留可核销",
          },
        ]);
      }
      await put("reservations", reservations);
      await put(
        "ledger",
        read("ledger").map((l) => ({
          ...l,
          source: reservations.some(
            (r) =>
              r.status === "reserved" &&
              l.source === `reservation:${r.id}:debit`,
          )
            ? "legacy:" + l.source
            : l.source,
        })),
      );
      for (const r of reservations.filter((r) => r.status === "reserved"))
        await db.run(
          "INSERT INTO ledger(user_id,delta,reason,source,created_at) VALUES(?,?,?,?,?)",
          [
            r.user_id,
            r.cost,
            "迁移：将旧预约预扣转换为冻结（可用积分不变）",
            `migration:reservation:${r.id}:hold_conversion`,
            stamp,
          ],
        );
      for (const c of read("complaints")) {
        await put("complaints", [
          {
            ...c,
            problem_type: "迁移历史工单",
            expected: "请核实并反馈处理结论",
            evidence: await photos(c.user_id, c.evidence),
            status: ["resolved", "closed"].includes(c.status)
              ? "awaiting_confirmation"
              : c.status,
            reason: c.response ? "v0.1 历史答复，待用户确认" : null,
          },
        ]);
        for (const [kind, content, actor] of [
          ["original", c.content, c.user_id],
          ["response", c.response, c.handler_id || school],
          ["appeal", c.appeal, c.user_id],
        ])
          if (content)
            await db.run(
              "INSERT INTO complaint_messages(complaint_id,actor_id,kind,content,photos,created_at) VALUES(?,?,?,?,?,?)",
              [c.id, actor, kind, content, "[]", c.updated_at],
            );
      }
      await put("events", read("events"));
      for (const a of read("activity_records"))
        await put("activity_records", [
          { ...a, proofs: await photos(a.verifier_id, a.proofs) },
        ]);
      for (const s of read("settings"))
        await db.run("INSERT INTO settings(setting_key,value) VALUES(?,?)", [
          "legacy_" + s.key,
          s.value,
        ]);
      await createService(db, files);
      await db.run(
        "INSERT INTO events(actor_id,entity,entity_id,action,detail,created_at) VALUES(?,?,?,?,?,?)",
        [
          school,
          "system",
          0,
          "legacy_migrated",
          JSON.stringify(summary),
          stamp,
        ],
      );
    });
    if (hash(await readFile(source)) !== before)
      throw new Error("源文件摘要意外变化，请检查外部进程");
    return summary;
  } finally {
    old.close();
    await db.close();
  }
}
