import { AppError, requireRole } from "./auth.mjs";
import { ROUTES, clean, text, integer, choice, unpack } from "./domain.mjs";

export function circulation(c) {
  const { db, row, event, files, now } = c;
  async function sources(ids, route, batchId = null) {
    if (
      !Array.isArray(ids) ||
      !ids.length ||
      ids.length > 100 ||
      new Set(ids.map(Number)).size !== ids.length
    )
      throw new AppError("请选择 1–100 条不重复的已分类旧物");
    const result = [];
    for (const id of [...ids].sort((a, b) => a - b)) {
      const d = await row("donations", id, true);
      if (
        d.status !== "classified" ||
        !d.confirmed_at ||
        !d.classified_at ||
        d.route !== route
      )
        throw new AppError("批次须由已交接、已分类且处理方向相同的旧物组成");
      const used = await db.get(
        "SELECT batch_id FROM batch_items WHERE donation_id=? AND active=1",
        [d.id],
      );
      if (used && used.batch_id !== Number(batchId))
        throw new AppError("来源已加入其他有效批次", 409);
      result.push(d);
    }
    return result;
  }
  async function items(id) {
    return db.all(
      "SELECT d.id,d.title,d.category,d.actual_quantity AS quantity,d.weight,d.classification,d.photos FROM batch_items bi JOIN donations d ON d.id=bi.donation_id WHERE bi.batch_id=? AND bi.active=1 ORDER BY d.id",
      [id],
    );
  }
  return {
    async batches(user) {
      requireRole(user, "institution", "school", "collector");
      const rows = await db.all(
        `SELECT b.*,u.name AS institution_name,pr.id AS latest_result_id,pr.status AS result_status,pr.result,pr.method AS process_method,pr.proofs,pr.progress,pr.quantity AS processed_quantity,pr.stock_state,pr.usable,pr.inventory_quantity,pr.review_note FROM batches b LEFT JOIN users u ON u.id=b.institution_id LEFT JOIN process_results pr ON pr.id=(SELECT MAX(p.id) FROM process_results p WHERE p.batch_id=b.id) ${user.role === "institution" ? "WHERE b.institution_id=? OR b.status='published'" : user.role === "collector" ? "WHERE EXISTS(SELECT 1 FROM batch_items bi JOIN donations d ON d.id=bi.donation_id WHERE bi.batch_id=b.id AND d.collector_id=?)" : ""} ORDER BY b.id DESC`,
        user.role === "school" ? [] : [user.id],
      );
      const profile =
        user.role === "institution"
          ? await db.get("SELECT * FROM institution_profiles WHERE user_id=?", [
              user.id,
            ])
          : null;
      for (const b of rows) {
        b.items = (await items(b.id)).map(unpack);
        b.categories = [...new Set(b.items.map((d) => d.category))];
        if (user.role === "institution" && b.institution_id !== user.id) {
          for (const k of ["result", "proofs", "review_note"]) delete b[k];
          b.eligible =
            !!profile?.active &&
            !!user.approved &&
            b.categories.every((cat) =>
              JSON.parse(profile.categories).includes(cat),
            );
        }
      }
      return rows.map(unpack);
    },
    async createBatch(user, input) {
      requireRole(user, "school");
      return db.tx(async () => {
        const route = choice(input.route, ROUTES, "处理方向"),
          rows = await sources(input.donationIds, route),
          quantity = rows.reduce((n, d) => n + d.actual_quantity, 0),
          weight = rows.reduce((n, d) => n + Number(d.weight), 0);
        const { id } = await db.run(
          "INSERT INTO batches(title,route,quantity,weight,requirements,created_at) VALUES(?,?,?,?,?,?)",
          [
            text(input.title, "批次名称", 100),
            route,
            quantity,
            weight,
            text(input.requirements, "接收要求", 1500),
            now(),
          ],
        );
        for (const d of rows)
          await db.run(
            "INSERT INTO batch_items(batch_id,donation_id) VALUES(?,?)",
            [id, d.id],
          );
        await event(
          user,
          "batch",
          id,
          "created",
          `创建批次，来源提交单 ${rows.map((d) => d.id).join("、")}`,
        );
        return unpack(await row("batches", id));
      });
    },
    async batchAction(user, id, action, input = {}) {
      requireRole(user, "institution", "school");
      return db.tx(async () => {
        const b = await row("batches", id, true);
        if (action === "edit") {
          requireRole(user, "school");
          if (!["draft", "published"].includes(b.status) || b.institution_id)
            throw new AppError("机构认领后不能直接修改合批和去向", 409);
          const route = choice(input.route, ROUTES, "处理方向"),
            rows = await sources(input.donationIds, route, b.id);
          await db.run("UPDATE batch_items SET active=0 WHERE batch_id=?", [
            b.id,
          ]);
          for (const d of rows)
            await db.run(
              "INSERT INTO batch_items(batch_id,donation_id,active) VALUES(?,?,1) ON DUPLICATE KEY UPDATE active=1",
              [b.id, d.id],
            );
          await db.run(
            "UPDATE batches SET title=?,route=?,quantity=?,weight=?,requirements=? WHERE id=?",
            [
              text(input.title, "批次名称", 100),
              route,
              rows.reduce((n, d) => n + d.actual_quantity, 0),
              rows.reduce((n, d) => n + Number(d.weight), 0),
              text(input.requirements, "接收要求", 1500),
              b.id,
            ],
          );
          await event(
            user,
            "batch",
            b.id,
            "corrected",
            "认领前纠正批次清单及去向",
          );
        } else if (action === "publish") {
          requireRole(user, "school");
          if (b.status !== "draft")
            throw new AppError("仅草稿批次可以发布", 409);
          await sources(
            (await items(b.id)).map((d) => d.id),
            b.route,
            b.id,
          );
          await db.run("UPDATE batches SET status='published' WHERE id=?", [
            b.id,
          ]);
          await event(user, "batch", b.id, "published", "发布待认领批次");
        } else if (action === "withdraw") {
          requireRole(user, "school");
          if (!["draft", "published"].includes(b.status))
            throw new AppError("仅未认领批次可撤回并释放来源", 409);
          await db.run("UPDATE batches SET status='withdrawn' WHERE id=?", [
            b.id,
          ]);
          await db.run("UPDATE batch_items SET active=0 WHERE batch_id=?", [
            b.id,
          ]);
          await event(
            user,
            "batch",
            b.id,
            "withdrawn",
            text(input.reason, "撤回原因", 1000),
          );
        } else if (action === "claim") {
          const profile = await c.activeInstitution(user);
          if (b.status !== "published" || b.institution_id)
            throw new AppError("批次已被认领或不再开放", 409);
          const list = await items(b.id);
          if (!list.every((d) => profile.categories.includes(d.category)))
            throw new AppError("批次含有本机构接收范围以外的物品", 403);
          await db.run(
            "UPDATE batches SET institution_id=?,status='claimed' WHERE id=?",
            [user.id, b.id],
          );
          await event(
            user,
            "batch",
            b.id,
            "claimed",
            "机构认领批次，等待实物核对",
          );
        } else if (action === "release") {
          requireRole(user, "school");
          if (!["claimed", "receipt_issue"].includes(b.status))
            throw new AppError("仅未接收批次可以重新开放认领", 409);
          await db.run(
            "UPDATE batches SET institution_id=NULL,status='published',receive_note=NULL WHERE id=?",
            [b.id],
          );
          await event(
            user,
            "batch",
            b.id,
            "released",
            text(input.reason, "重新开放原因", 1000),
          );
        } else if (action === "receive" || action === "receipt-issue") {
          await c.activeInstitution(user);
          if (b.institution_id !== user.id)
            throw new AppError("只能接收本机构认领的批次", 403);
          if (b.status !== "claimed")
            throw new AppError(
              "当前批次不能接收，存在差异时须先由学校核实",
              409,
            );
          if (action === "receipt-issue") {
            await db.run(
              "UPDATE batches SET status='receipt_issue',receive_note=? WHERE id=?",
              [text(input.reason, "差异说明", 1500), b.id],
            );
            await event(user, "batch", b.id, "receipt_issue", input.reason);
          } else {
            if (integer(input.quantity, "核对数量", 1, 50000) !== b.quantity)
              throw new AppError(
                "实物数量与清单不符，请登记接收差异并等待核实",
              );
            await db.run(
              "UPDATE batches SET status='received',received_at=?,receive_note=? WHERE id=?",
              [now(), clean(input.note).slice(0, 1500), b.id],
            );
            await event(
              user,
              "batch",
              b.id,
              "received",
              `清单核对一致，接收 ${b.quantity} 件`,
            );
          }
        } else if (action === "resolve-receipt") {
          requireRole(user, "school");
          if (b.status !== "receipt_issue")
            throw new AppError("该批次没有待核实接收差异", 409);
          const decision = choice(
              input.decision,
              ["continue", "terminate"],
              "处理决定",
            ),
            reason = text(input.reason, "核实结论", 1500);
          await db.run(
            "UPDATE batches SET status=?,receive_note=? WHERE id=?",
            [decision === "continue" ? "claimed" : "terminated", reason, b.id],
          );
          if (decision === "terminate")
            await db.run("UPDATE batch_items SET active=0 WHERE batch_id=?", [
              b.id,
            ]);
          await event(
            user,
            "batch",
            b.id,
            "receipt_resolved",
            `${decision === "continue" ? "核实后请机构重新核对接收" : "终止该批次并释放来源"}：${reason}`,
          );
        } else if (action === "process" || action === "supplement") {
          await c.activeInstitution(user);
          if (b.institution_id !== user.id)
            throw new AppError("只能处理本机构已接收的批次", 403);
          if (!["received", "processed"].includes(b.status))
            throw new AppError("批次须接收且差异已核实后才能处理", 409);
          const latest = await db.get(
            "SELECT * FROM process_results WHERE batch_id=? ORDER BY revision DESC LIMIT 1",
            [b.id],
          );
          if (latest?.status === "pending")
            throw new AppError("已有处理结果等待审核，不能重复提交", 409);
          let v;
          if (action === "supplement") {
            if (!latest || latest.status !== "approved")
              throw new AppError("仅已审核的结果可以补充完整证明");
            v = {
              ...latest,
              result:
                latest.result +
                "\n补充核实：" +
                text(input.note, "核实说明", 1000),
              proofs: JSON.stringify(
                await files.validate(user, input.proofs, true),
              ),
            };
          } else {
            const quantity = integer(input.quantity, "处理数量", 1, b.quantity),
              progress = choice(
                input.progress,
                ["processing", "completed"],
                "处理进度",
              ),
              stockState = choice(
                input.stockState,
                ["in_stock", "donated", "repairing", "recycled"],
                "实物状态",
              ),
              usable = input.usable === true ? 1 : 0,
              inventory = integer(
                input.inventoryQuantity ?? 0,
                "仍在库可用数量",
                0,
                quantity,
              );
            if ((stockState !== "in_stock" || !usable) && inventory)
              throw new AppError(
                "已捐出、维修未完成或不可用物品不能登记为可领取库存",
              );
            const processedAt = c.timestamp(input.processTime, "处理时间");
            if (b.received_at && processedAt < b.received_at)
              throw new AppError(
                "处理时间不能早于机构接收批次的时间，请核对时间顺序",
              );
            v = {
              progress,
              quantity,
              process_time: processedAt,
              method: choice(
                input.method,
                ["共享", "捐赠", "维修", "材料回收"],
                "处理方式",
              ),
              result: text(input.result, "处理说明", 2000),
              proofs: JSON.stringify(
                await files.validate(user, input.proofs, true),
              ),
              stock_state: stockState,
              usable,
              inventory_quantity: inventory,
            };
            if (v.process_time > now())
              throw new AppError("实际处理时间不能晚于当前时间");
          }
          const { id: resultId } = await db.run(
            "INSERT INTO process_results(batch_id,institution_id,revision,progress,quantity,process_time,method,result,proofs,stock_state,usable,inventory_quantity,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
            [
              b.id,
              user.id,
              (latest?.revision || 0) + 1,
              v.progress,
              v.quantity,
              v.process_time,
              v.method,
              v.result,
              v.proofs,
              v.stock_state,
              v.usable,
              v.inventory_quantity,
              now(),
            ],
          );
          await event(
            user,
            "batch",
            b.id,
            "process_submitted",
            `处理结果修订 ${resultId} 已提交，等待学校审核`,
          );
        } else throw new AppError("未知操作", 404);
        return unpack(await row("batches", b.id));
      });
    },
    async reviewResult(user, id, input) {
      requireRole(user, "school");
      return db.tx(async () => {
        const pr = await row("process_results", id, true),
          b = await row("batches", pr.batch_id, true);
        if (pr.status !== "pending") throw new AppError("该修订已经审核", 409);
        const status = choice(
            input.status,
            ["approved", "rejected"],
            "审核结果",
          ),
          reason = text(input.reason, "审核依据", 1500);
        if (status === "approved") {
          const allocated = (
            await db.get(
              `SELECT COALESCE(SUM(CASE WHEN l.status='rejected' THEN 0 WHEN l.status='withdrawn' THEN (SELECT COALESCE(SUM(r.quantity),0) FROM reservations r WHERE r.listing_id=l.id AND r.status='redeemed') ELSE l.total+(SELECT COALESCE(SUM(r.quantity),0) FROM reservations r WHERE r.listing_id=l.id AND r.status='redeemed') END),0) AS n FROM listings l WHERE l.batch_id=?`,
              [b.id],
            )
          ).n;
          if (
            allocated > pr.inventory_quantity ||
            (allocated && (!pr.usable || pr.stock_state !== "in_stock"))
          )
            throw new AppError(
              "新结果与已分配的公益物品数量或状态冲突，请先核实并处理上架物品",
              409,
            );
          await db.run("UPDATE batches SET status=? WHERE id=?", [
            pr.progress === "completed" ? "processed" : "received",
            b.id,
          ]);
        }
        await db.run(
          "UPDATE process_results SET status=?,review_note=?,reviewer_id=?,reviewed_at=? WHERE id=?",
          [status, reason, user.id, now(), pr.id],
        );
        await event(
          user,
          "batch",
          b.id,
          status === "approved" ? "result_approved" : "result_rejected",
          `修订 ${pr.revision}：${reason}`,
        );
        return unpack(await row("process_results", pr.id));
      });
    },
    async resultHistory(user, id) {
      requireRole(user, "school", "institution");
      const b = await row("batches", id);
      if (user.role === "institution" && b.institution_id !== user.id)
        throw new AppError("只能查看本机构处理修订", 403);
      return (
        await db.all(
          "SELECT * FROM process_results WHERE batch_id=? ORDER BY revision DESC",
          [b.id],
        )
      ).map(unpack);
    },
  };
}
