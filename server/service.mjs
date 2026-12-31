import { requireRole, publicUser } from "./auth.mjs";
import {
  context,
  CATEGORIES,
  CAMPUSES,
  CLASSIFICATIONS,
  ROUTES,
  mapSettings,
} from "./domain.mjs";
import { collection } from "./collection.mjs";
import { circulation } from "./circulation.mjs";
import { complaints } from "./complaints.mjs";
import { idempotency } from "./idempotency.mjs";
import { listings } from "./listings.mjs";
import { reservations } from "./reservations.mjs";
import { management } from "./management.mjs";
import { notifications } from "./notifications.mjs";

const reservationWrites = new Set(["reserve", "cancelReservation", "redeem"]);

async function dashboardCounts(db, userId) {
  return db.get(
    `SELECT totals.*, processed.*, personal.*,
       (SELECT COALESCE(SUM(quantity),0) FROM reservations WHERE status='redeemed') AS claims,
       (SELECT COUNT(*) FROM reservations WHERE user_id=? AND status='reserved') AS my_reservations,
       (SELECT COUNT(*) FROM notifications WHERE user_id=? AND read_at IS NULL) AS unread_notifications,
       (SELECT COALESCE(MAX(id),0) FROM events) AS version
     FROM (
       SELECT COUNT(*) AS donations,
         COALESCE(SUM(CASE WHEN confirmed_at IS NOT NULL AND status NOT IN ('voided','terminated') THEN actual_quantity ELSE 0 END),0) AS items
       FROM donations WHERE status<>'draft'
     ) AS totals
     CROSS JOIN (
       SELECT COUNT(*) AS processed, COALESCE(SUM(b.weight),0) AS weight
       FROM batches b
       WHERE EXISTS(
         SELECT 1 FROM process_results pr WHERE pr.batch_id=b.id AND pr.status='approved' AND pr.progress='completed'
       )
     ) AS processed
     CROSS JOIN (
       SELECT COUNT(*) AS my_donations,
         COALESCE(SUM(status IN ('draft','submitted','pending','assigned','accepted','pending_fixed','awaiting_confirmation')),0) AS my_pending
       FROM donations WHERE user_id=?
     ) AS personal`,
    [userId, userId, userId],
  );
}

export async function createService(db, files, options = {}) {
  const c = context(db, files, options),
    { now } = c;
  for (const [k, v] of Object.entries({
    reservationHours: 48,
    complaintDays: 3,
    pointRuleVersion: 1,
  }))
    await db.run("INSERT IGNORE INTO settings(setting_key,value) VALUES(?,?)", [
      k,
      JSON.stringify(v),
    ]);
  if (!(await db.get("SELECT COUNT(*) AS n FROM point_rules")).n)
    for (const category of CATEGORIES)
      await db.run(
        "INSERT IGNORE INTO point_rules(version,category,basis,rate,actor_id,created_at) VALUES(?,?,?,?,?,?)",
        [1, category, "quantity", 10, 0, now()],
      );
  const runIdempotently = idempotency(db, now);
  const { cancelForWithdrawal, ...pickup } = reservations(c, runIdempotently);
  const { notify, ...inbox } = notifications(c);
  // origins 只用于拼 CSP，不必发给页面。
  const { origins: _origins, ...publicMapSettings } =
    options.map || mapSettings();
  const service = {
    ...collection(c, notify),
    ...inbox,
    ...circulation(c),
    ...pickup,
    ...listings(c, { expire: pickup.expire, cancelForWithdrawal }),
    ...complaints(c),
    ...management(c),
    db,
    now,
    settings: c.config,
    async bootstrap(user) {
      requireRole(
        user,
        "member",
        "collector",
        "institution",
        "school",
        "admin",
      );
      await service.expire();
      const [points, config, rules, counts, institutions, collectors] =
        await Promise.all([
          c.pointsAccount.balance(user.id),
          c.config(),
          c.rules(),
          dashboardCounts(db, user.id),
          db.all(
            "SELECT u.id,u.name FROM users u JOIN institution_profiles p ON p.user_id=u.id WHERE u.role='institution' AND u.enabled=1 AND u.approved=1 AND p.active=1",
          ),
          user.role === "school"
            ? db.all(
                "SELECT id,name,campus,enabled FROM users WHERE role='collector' AND enabled=1",
              )
            : [],
        ]);
      return {
        user: publicUser(user),
        ...points,
        settings: { ...config, rules },
        demo: c.demo,
        map: publicMapSettings,
        categories: CATEGORIES,
        campuses: CAMPUSES,
        routes: ROUTES,
        classifications: CLASSIFICATIONS,
        institutions,
        collectors,
        summary: {
          donations: counts.donations,
          items: counts.items,
          processed: counts.processed,
          weight: counts.weight,
          claims: counts.claims,
        },
        my: {
          donations: counts.my_donations,
          pending: counts.my_pending,
          reservations: counts.my_reservations,
        },
        version: counts.version,
        unreadNotifications: counts.unread_notifications,
      };
    },
    async publicMap() {
      return { ...publicMapSettings, points: await service.publicPoints() };
    },
    // 清理已经没有用处的记录；业务数据和审计事件不在此列。
    async cleanup() {
      const time = now(),
        before = (ms) => new Date(Date.parse(time) - ms).toISOString();
      await db.run("DELETE FROM sessions WHERE expires_at<?", [time]);
      await db.run("DELETE FROM idempotency WHERE created_at<?", [
        before(7 * 86400000),
      ]);
      await db.run("DELETE FROM integration_nonces WHERE created_at<?", [
        before(3600000),
      ]);
      await db.run("DELETE FROM collector_positions WHERE updated_at<?", [
        before(86400000),
      ]);
    },
    async updates(user) {
      requireRole(
        user,
        "member",
        "collector",
        "institution",
        "school",
        "admin",
      );
      return db.get(
        `SELECT (SELECT COALESCE(MAX(id),0) FROM events) AS version,
                (SELECT COUNT(*) FROM notifications WHERE user_id=? AND read_at IS NULL) AS unreadNotifications`,
        [user.id],
      );
    },
    write(user, name, args, request) {
      if (reservationWrites.has(name))
        return service[name](user, ...args, request);
      return runIdempotently(user, request, () => service[name](user, ...args));
    },
  };
  return service;
}
