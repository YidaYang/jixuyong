import { AppError, requireRole } from "./auth.mjs";
import {
  CATEGORIES,
  CAMPUSES,
  choice,
  coordinates,
  integer,
  text,
  unpack,
} from "./domain.mjs";

export function listings(c, { expire, cancelForWithdrawal }) {
  const { db, row, event, now, files } = c;
  async function listingFields(user, input) {
    const photos = await files.validate(user, input.photos, true, true),
      total = integer(input.quantity, "物品数量", 1, 500),
      start = c.timestamp(input.pickupStart, "领取开始时间"),
      end = c.timestamp(input.pickupEnd, "领取截止时间");
    if (start >= end || end <= now())
      throw new AppError("领取结束须晚于开始和当前时间");
    if (input.stockState !== "in_stock" || input.usable !== true)
      throw new AppError("只有仍在库且可正常使用的物品可以申请上架");
    return {
      title: text(input.title, "物品名称", 80),
      category: choice(input.category, CATEGORIES, "类别"),
      description: text(input.description, "物品说明", 1500),
      photos: JSON.stringify(photos),
      total,
      points: integer(input.points, "所需积分", 0, 100000),
      campus: choice(input.campus, CAMPUSES, "校区"),
      pickup: text(input.pickup, "领取地点", 200),
      ...coordinates(input, "领取位置"),
      item_condition: text(input.condition, "物品成色", 150),
      pickup_start: start,
      pickup_end: end,
      per_person_limit: integer(input.perPersonLimit, "每人可领数量", 1, 500),
    };
  }
  async function checkInventory(batchId, quantity, excludeId = null) {
    const b = await row("batches", batchId, true);
    const result = await db.get(
      "SELECT * FROM process_results WHERE batch_id=? AND status='approved' ORDER BY revision DESC LIMIT 1",
      [b.id],
    );
    if (
      !result ||
      !result.usable ||
      result.stock_state !== "in_stock" ||
      result.progress !== "completed"
    )
      throw new AppError(
        "来源物品须处理完成、经学校审核且仍在库可用；已捐出或维修未完成不得上架",
      );
    const allocation = (
      await db.get(
        `SELECT COALESCE(SUM(CASE WHEN l.status='rejected' THEN 0 WHEN l.status='withdrawn' THEN (SELECT COALESCE(SUM(r.quantity),0) FROM reservations r WHERE r.listing_id=l.id AND r.status='redeemed') ELSE l.total+(SELECT COALESCE(SUM(r.quantity),0) FROM reservations r WHERE r.listing_id=l.id AND r.status='redeemed') END),0) AS n FROM listings l WHERE l.batch_id=? AND l.id<>?`,
        [b.id, excludeId || 0],
      )
    ).n;
    if (allocation + quantity > result.inventory_quantity)
      throw new AppError("发布数量超过批次仍在库且尚未分配的数量", 409);
    return { b, result };
  }
  return {
    async listings(user) {
      requireRole(
        user,
        "member",
        "collector",
        "institution",
        "school",
        "admin",
      );
      await expire();
      // 领取期限已过的物品不再是“可预约”：普通用户的列表里不出现，
      // 学校和发布机构看到的状态是 ended（数据库里仍是 approved，库存核算不变）。
      const time = now(),
        open = "(l.status='approved' AND l.pickup_end>?)",
        where =
          user.role === "school"
            ? "1=1"
            : user.role === "institution"
              ? `${open} OR l.publisher_id=?`
              : open,
        args =
          user.role === "school"
            ? []
            : user.role === "institution"
              ? [time, user.id]
              : [time];
      return (
        await db.all(
          `SELECT l.*,u.name AS publisher_name FROM listings l JOIN users u ON u.id=l.publisher_id WHERE ${where} ORDER BY l.id DESC`,
          args,
        )
      ).map((l) =>
        unpack(
          l.status === "approved" && l.pickup_end <= time
            ? { ...l, status: "ended" }
            : l,
        ),
      );
    },
    async createListing(user, input) {
      await c.activeInstitution(user);
      const v = await listingFields(user, input);
      return db.tx(async () => {
        const { b, result } = await checkInventory(input.batchId, v.total);
        if (b.institution_id !== user.id)
          throw new AppError("只能发布本机构处理的物品", 403);
        const keys = Object.keys(v),
          values = Object.values(v);
        const { id } = await db.run(
          `INSERT INTO listings(publisher_id,batch_id,result_id,${keys.join(",")},available,created_at) VALUES(${Array(
            keys.length + 5,
          )
            .fill("?")
            .join(",")})`,
          [user.id, b.id, result.id, ...values, v.total, now()],
        );
        await event(user, "listing", id, "submitted", "物品资料提交学校审核");
        return unpack(await row("listings", id));
      });
    },
    async editListing(user, id, input) {
      await c.activeInstitution(user);
      const v = await listingFields(user, input);
      return db.tx(async () => {
        const l = await row("listings", id, true);
        if (l.publisher_id !== user.id)
          throw new AppError("只能修改本机构物品", 403);
        if (l.status !== "rejected")
          throw new AppError("仅退回的物品可以修改重交", 409);
        const { result } = await checkInventory(l.batch_id, v.total, l.id);
        await db.run(
          "INSERT INTO listing_revisions(listing_id,actor_id,snapshot,created_at) VALUES(?,?,?,?)",
          [l.id, user.id, JSON.stringify(l), now()],
        );
        const keys = Object.keys(v);
        await db.run(
          `UPDATE listings SET ${keys.map((k) => k + "=?").join(",")},available=?,result_id=?,status='pending',review_note=NULL WHERE id=?`,
          [...Object.values(v), v.total, result.id, l.id],
        );
        await event(
          user,
          "listing",
          l.id,
          "resubmitted",
          "修改后重新提交审核，保留原资料和驳回理由",
        );
        return unpack(await row("listings", l.id));
      });
    },
    async reviewListing(user, id, input) {
      requireRole(user, "school");
      return db.tx(async () => {
        const l = await row("listings", id, true);
        if (l.status !== "pending") throw new AppError("该物品已审核", 409);
        const status = choice(
            input.status,
            ["approved", "rejected"],
            "审核结果",
          ),
          reason = text(input.reason, "审核说明", 1500);
        if (status === "approved") {
          if (
            !l.usable ||
            l.stock_state !== "in_stock" ||
            l.pickup_end <= now()
          )
            throw new AppError("实物状态或领取安排不满足上架要求");
          if (l.batch_id) await checkInventory(l.batch_id, l.total, l.id);
        }
        await db.run("UPDATE listings SET status=?,review_note=? WHERE id=?", [
          status,
          reason,
          l.id,
        ]);
        await event(user, "listing", l.id, status, reason);
        return unpack(await row("listings", l.id));
      });
    },
    async withdrawListing(user, id, input) {
      requireRole(user, "school");
      return db.tx(async () => {
        const l = await row("listings", id, true);
        if (!["approved", "pending"].includes(l.status))
          throw new AppError("当前状态不能下架", 409);
        const reason = text(input.reason, "下架原因", 1000);
        await cancelForWithdrawal(l.id);
        await db.run(
          "UPDATE listings SET status='withdrawn',review_note=? WHERE id=?",
          [reason, l.id],
        );
        await event(user, "listing", l.id, "withdrawn", reason);
        return unpack(await row("listings", l.id));
      });
    },
  };
}
