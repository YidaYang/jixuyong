import { randomBytes } from "node:crypto";
import { AppError, requireRole } from "./auth.mjs";
import { clean, integer, unpack } from "./domain.mjs";

export function reservations(c, runIdempotently) {
  const { db, row, event, pointsAccount, now } = c;
  async function release(r, status) {
    const changed = await db.run(
      "UPDATE reservations SET status=? WHERE id=? AND status='reserved'",
      [status, r.id],
    );
    if (!changed.changes) throw new AppError("预约已处理", 409);
    await db.run(
      "UPDATE listings SET available=available+?,reserved=reserved-? WHERE id=?",
      [r.quantity, r.quantity, r.listing_id],
    );
    await pointsAccount.recordReservationRelease(r, status);
    await event(null, "reservation", r.id, status, "解冻积分并释放预留物品");
  }
  async function expireThrough(cutoff) {
    const candidates = await db.all(
      "SELECT id,user_id,listing_id FROM reservations WHERE status='reserved' AND expires_at<=? ORDER BY listing_id,user_id,id",
      [cutoff],
    );
    for (const candidate of candidates)
      await db.tx(async () => {
        await row("listings", candidate.listing_id, true);
        await row("users", candidate.user_id, true);
        const r = await row("reservations", candidate.id, true);
        if (r.status === "reserved" && r.expires_at <= cutoff)
          await release(r, "expired");
      });
  }

  let expiryPass;
  async function expire() {
    const requestedCutoff = now();
    // Share an active scan only if it covers the caller's deadline.
    while (expiryPass && expiryPass.cutoff < requestedCutoff)
      await expiryPass.done;
    if (!expiryPass) {
      const current = now();
      const cutoff = current > requestedCutoff ? current : requestedCutoff;
      expiryPass = {
        cutoff,
        done: expireThrough(cutoff).finally(() => {
          expiryPass = undefined;
        }),
      };
    }
    await expiryPass.done;
  }

  const writeReservation = (user, request, action) =>
    runIdempotently(user, request, () => db.tx(action), expire);

  // The caller holds the listing row in the same transaction.
  async function cancelForWithdrawal(listingId) {
    const active = await db.all(
      "SELECT * FROM reservations WHERE listing_id=? AND status='reserved' ORDER BY user_id,id FOR UPDATE",
      [listingId],
    );
    for (const reservation of active)
      await row("users", reservation.user_id, true);
    for (const reservation of active) await release(reservation, "cancelled");
  }

  return {
    expire,
    cancelForWithdrawal,
    async reserve(user, input, request) {
      requireRole(user, "member");
      return writeReservation(user, request, async () => {
        const l = await row("listings", input.listingId, true);
        await row("users", user.id, true);
        const quantity = integer(input.quantity, "预约数量", 1, 500);
        if (l.status !== "approved" || l.pickup_end <= now())
          throw new AppError("物品未上架、已领完或超过领取期限", 409);
        if (l.available < quantity)
          throw new AppError("可预约库存不足", 409, "OUT_OF_STOCK");
        const previous = (
          await db.get(
            "SELECT COALESCE(SUM(quantity),0) AS n FROM reservations WHERE user_id=? AND listing_id=? AND status IN ('reserved','redeemed')",
            [user.id, l.id],
          )
        ).n;
        if (previous + quantity > l.per_person_limit)
          throw new AppError(
            `超过每人最多 ${l.per_person_limit} 件的领取限额`,
            409,
          );
        if (
          await db.get(
            "SELECT id FROM reservations WHERE user_id=? AND listing_id=? AND status='reserved'",
            [user.id, l.id],
          )
        )
          throw new AppError("已有此物品有效预约，请勿重复提交", 409);
        const cost = l.points * quantity,
          points = await pointsAccount.balance(user.id);
        if (points.balance < cost)
          throw new AppError(
            "可用积分不足，冻结积分不可重复使用",
            409,
            "INSUFFICIENT_POINTS",
          );
        const cfg = await c.config(),
          expires = new Date(
            Math.min(
              Date.parse(l.pickup_end),
              Math.max(c.clock().getTime(), Date.parse(l.pickup_start)) +
                cfg.reservationHours * 3600000,
            ),
          ).toISOString();
        const { id } = await db.run(
          "INSERT INTO reservations(user_id,listing_id,quantity,cost,code,expires_at,created_at) VALUES(?,?,?,?,?,?,?)",
          [
            user.id,
            l.id,
            quantity,
            cost,
            randomBytes(8).toString("hex").toUpperCase(),
            expires,
            now(),
          ],
        );
        await db.run(
          "UPDATE listings SET available=available-?,reserved=reserved+? WHERE id=?",
          [quantity, quantity, l.id],
        );
        await pointsAccount.recordReservationHold({
          userId: user.id,
          id,
          cost,
        });
        await event(
          user,
          "reservation",
          id,
          "reserved",
          `预留 ${quantity} 件，冻结 ${cost} 分，尚未扣除`,
        );
        return row("reservations", id);
      });
    },
    async reservations(user, filter = {}) {
      requireRole(
        user,
        "member",
        "collector",
        "institution",
        "school",
        "admin",
      );
      await expire();
      let where =
          user.role === "school"
            ? "1=1"
            : user.role === "institution"
              ? "l.publisher_id=?"
              : "r.user_id=?",
        args = user.role === "school" ? [] : [user.id];
      if (user.role === "school" && filter.from) {
        where += " AND r.created_at>=?";
        args.push(c.timestamp(filter.from));
      }
      if (user.role === "school" && filter.to) {
        where += " AND r.created_at<=?";
        args.push(c.timestamp(filter.to));
      }
      return (
        await db.all(
          `SELECT r.*,l.title,l.pickup,l.campus,l.lat,l.lng,l.photos,l.pickup_start,l.pickup_end,u.name AS recipient_name FROM reservations r JOIN listings l ON l.id=r.listing_id JOIN users u ON u.id=r.user_id WHERE ${where} ORDER BY r.id DESC`,
          args,
        )
      ).map((r) => {
        // 领取码只给预约人和负责核销的学校；发布机构不需要也不应看到。
        if (user.role === "institution") delete r.code;
        return unpack(r);
      });
    },
    async cancelReservation(user, id, request) {
      requireRole(user, "member");
      return writeReservation(user, request, async () => {
        const candidate = await row("reservations", id);
        c.own(user, candidate);
        await row("listings", candidate.listing_id, true);
        await row("users", user.id, true);
        const r = await row("reservations", candidate.id, true);
        if (r.status !== "reserved" || r.expires_at <= now())
          throw new AppError("该预约已处理或已过期", 409);
        await release(r, "cancelled");
        return row("reservations", r.id);
      });
    },
    async redeem(user, input, request) {
      requireRole(user, "school");
      return writeReservation(user, request, async () => {
        const reservation = await db.get(
          "SELECT id,user_id,listing_id FROM reservations WHERE code=?",
          // 页面上的领取码按四位一组显示，复制过来会带空格或短横线。
          [clean(input.code).replace(/[\s-]+/g, "").toUpperCase()],
        );
        if (!reservation) throw new AppError("领取凭证不存在", 404);
        const l = await row("listings", reservation.listing_id, true);
        await row("users", reservation.user_id, true);
        const r = await row("reservations", reservation.id, true);
        if (r.status !== "reserved" || r.expires_at <= now())
          throw new AppError("预约已领取、取消或过期", 409);
        if (now() < l.pickup_start || now() > l.pickup_end)
          throw new AppError("当前不在约定领取时间内");
        await db.run(
          "UPDATE reservations SET status='redeemed',redeemed_at=? WHERE id=?",
          [now(), r.id],
        );
        await db.run(
          "UPDATE listings SET status=CASE WHEN total=? THEN 'sold_out' ELSE status END,reserved=reserved-?,total=total-? WHERE id=?",
          [r.quantity, r.quantity, r.quantity, l.id],
        );
        await pointsAccount.recordReservationDebit(r);
        await event(
          user,
          "reservation",
          r.id,
          "redeemed",
          `学校核销并交付 ${r.quantity} 件，积分和实物只扣除一次`,
        );
        return row("reservations", r.id);
      });
    },
    async ledger(user) {
      requireRole(
        user,
        "member",
        "collector",
        "institution",
        "school",
        "admin",
      );
      await expire();
      return pointsAccount.statement(user.id);
    },
  };
}
