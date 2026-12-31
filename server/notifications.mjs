import { AppError, requireRole } from "./auth.mjs";
import { integer } from "./domain.mjs";

export function notifications({ db, now }) {
  async function unreadCount(userId) {
    return (
      await db.get(
        "SELECT COUNT(*) AS count FROM notifications WHERE user_id=? AND read_at IS NULL",
        [userId],
      )
    ).count;
  }

  return {
    async notify({ id: eventId }, recipients) {
      const unique = [...new Set(recipients.filter(Boolean))].sort(
        (a, b) => a - b,
      );
      for (const userId of unique)
        await db.run(
          "INSERT INTO notifications(user_id,event_id) VALUES(?,?)",
          [userId, eventId],
        );
    },
    async inbox(user) {
      requireRole(user, "member", "collector");
      return db.tx(async () => ({
        unread: await unreadCount(user.id),
        items: await db.all(
          `SELECT n.event_id AS id,n.read_at,e.action,e.created_at,
                  d.id AS donation_id,d.title
           FROM notifications n JOIN events e ON e.id=n.event_id
           JOIN donations d ON d.id=e.entity_id
           WHERE n.user_id=? AND e.entity='donation'
           ORDER BY (n.read_at IS NULL) DESC,n.event_id DESC LIMIT 50`,
          [user.id],
        ),
      }));
    },
    async readNotification(user, id) {
      requireRole(user, "member", "collector");
      const notificationId = integer(
        id,
        "通知编号",
        1,
        Number.MAX_SAFE_INTEGER,
      );
      return db.tx(async () => {
        const notice = await db.get(
          "SELECT e.entity_id AS donationId FROM notifications n JOIN events e ON e.id=n.event_id WHERE n.user_id=? AND n.event_id=?",
          [user.id, notificationId],
        );
        if (!notice) throw new AppError("通知不存在", 404);
        await db.run(
          "UPDATE notifications SET read_at=? WHERE user_id=? AND event_id=? AND read_at IS NULL",
          [now(), user.id, notificationId],
        );
        return { ...notice, unread: await unreadCount(user.id) };
      });
    },
  };
}
