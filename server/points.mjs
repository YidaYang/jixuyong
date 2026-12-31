export function createPointsAccount(db, now) {
  const record = (userId, delta, reason, source) =>
    db.run(
      "INSERT IGNORE INTO ledger(user_id,delta,reason,source,created_at) VALUES(?,?,?,?,?)",
      [userId, delta, reason, source, now()],
    );

  async function balance(userId) {
    const { total, frozen } = await db.get(
      `SELECT
         (SELECT COALESCE(SUM(delta),0) FROM ledger WHERE user_id=?) AS total,
         (SELECT COALESCE(SUM(cost),0) FROM reservations WHERE user_id=? AND status='reserved') AS frozen`,
      [userId, userId],
    );
    return { total, frozen, balance: total - frozen };
  }

  return {
    balance,
    async statement(userId) {
      return db.tx(async () => ({
        ...(await balance(userId)),
        entries: await db.all(
          "SELECT * FROM ledger WHERE user_id=? ORDER BY id DESC",
          [userId],
        ),
        holds: await db.all(
          "SELECT id,cost,expires_at FROM reservations WHERE user_id=? AND status='reserved'",
          [userId],
        ),
      }));
    },
    async donationReward(donation) {
      const rule = await db.get(
        "SELECT * FROM point_rules WHERE category=? ORDER BY version DESC LIMIT 1",
        [donation.category],
      );
      if (!rule) return null;
      // Multiply the stored three-decimal values as integers before rounding down.
      const amount =
        rule.basis === "weight" ? donation.weight : donation.actual_quantity;
      const amountInThousandths = Math.round(Number(amount) * 1000);
      const rateInThousandths = Math.round(Number(rule.rate) * 1000);
      const points = Math.floor(
        (amountInThousandths * rateInThousandths) / 1_000_000,
      );
      return { rule, points };
    },
    awardDonation(donation, { rule, points }) {
      return record(
        donation.user_id,
        points,
        `旧物分类回收 #${donation.id}（规则 v${rule.version}）`,
        `donation:${donation.id}:reward`,
      );
    },
    async reverseDonation(donation, reason) {
      const credit = await db.get("SELECT delta FROM ledger WHERE source=?", [
        `donation:${donation.id}:reward`,
      ]);
      if (credit)
        await record(
          donation.user_id,
          -credit.delta,
          `回收记录 #${donation.id} 撤销：${reason}`,
          `donation:${donation.id}:reversal`,
        );
    },
    recordReservationHold({ userId, id, cost }) {
      return record(
        userId,
        0,
        `预约 #${id}，冻结 ${cost} 积分`,
        `reservation:${id}:hold`,
      );
    },
    recordReservationRelease(reservation, status) {
      const action = status === "expired" ? "逾期" : "取消";
      return record(
        reservation.user_id,
        0,
        `${action}预约 #${reservation.id}，解冻 ${reservation.cost} 积分`,
        `reservation:${reservation.id}:release`,
      );
    },
    recordReservationDebit(reservation) {
      return record(
        reservation.user_id,
        -reservation.cost,
        `公益领取 #${reservation.id}，扣除冻结积分`,
        `reservation:${reservation.id}:debit`,
      );
    },
    adjustComplaint(complaint, delta, reason, operationHash) {
      return record(
        complaint.user_id,
        delta,
        `投诉 #${complaint.id} 核实更正：${reason}`,
        `complaint:${complaint.id}:adjust:${operationHash}`,
      );
    },
    awardActivity(userId, id, points, title) {
      return record(
        userId,
        points,
        "活动参与：" + title,
        `activity:${id}:reward`,
      );
    },
    reverseActivity(activity, reason) {
      return record(
        activity.user_id,
        -activity.points,
        `活动 #${activity.id} 撤销：${reason}`,
        `activity:${activity.id}:reversal`,
      );
    },
  };
}
