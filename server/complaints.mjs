import { createHash } from "node:crypto";
import { AppError, requireRole } from "./auth.mjs";
import { choice, integer, text, unpack } from "./domain.mjs";

export function complaints(c) {
  const { db, row, event, pointsAccount, now, files } = c;
  async function complaintAccess(user, complaint) {
    requireRole(user, "member", "collector", "institution", "school");
    if (
      user.role === "school" ||
      complaint.user_id === user.id ||
      (await db.get(
        "SELECT user_id FROM complaint_participants WHERE complaint_id=? AND user_id=?",
        [complaint.id, user.id],
      ))
    )
      return;
    throw new AppError("此工单仅限投诉人或学校授权人员查看", 403);
  }
  return {
    async complaints(user) {
      requireRole(user, "member", "collector", "institution", "school");
      const rows = await db.all(
        `SELECT DISTINCT c.*,u.name AS complainant,h.name AS handler FROM complaints c JOIN users u ON u.id=c.user_id LEFT JOIN users h ON h.id=c.handler_id LEFT JOIN complaint_participants p ON p.complaint_id=c.id ${user.role === "school" ? "" : "WHERE c.user_id=? OR p.user_id=?"} ORDER BY c.id DESC`,
        user.role === "school" ? [] : [user.id, user.id],
      );
      for (const complaint of rows) {
        complaint.messages = (
          await db.all(
            "SELECT m.*,u.name AS actor FROM complaint_messages m JOIN users u ON u.id=m.actor_id WHERE m.complaint_id=? ORDER BY m.id",
            [complaint.id],
          )
        ).map(unpack);
        complaint.participants = await db.all(
          "SELECT p.user_id,u.name FROM complaint_participants p JOIN users u ON u.id=p.user_id WHERE complaint_id=?",
          [complaint.id],
        );
      }
      return rows.map(unpack);
    },
    async createComplaint(user, input) {
      requireRole(user, "member", "collector", "institution");
      const type = choice(
          input.targetType,
          ["donation", "reservation"],
          "关联类型",
        ),
        target = await row(
          type === "donation" ? "donations" : "reservations",
          input.targetId,
        );
      if (type === "donation") await c.canDonation(user, target);
      else if (target.user_id !== user.id)
        throw new AppError("只能关联本人领取记录", 403);
      const evidence = await files.validate(user, input.evidence || []);
      return db.tx(async () => {
        const { id } = await db.run(
          "INSERT INTO complaints(user_id,target_type,target_id,problem_type,subject,content,expected,evidence,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
          [
            user.id,
            type,
            target.id,
            choice(
              input.problemType,
              [
                "预约安排",
                "交接差异",
                "处理进度",
                "积分问题",
                "公益领取",
                "其他",
              ],
              "问题类型",
            ),
            text(input.subject, "问题标题", 80),
            text(input.content, "问题描述", 2000),
            text(input.expected, "期望处理结果", 1000),
            JSON.stringify(evidence),
            now(),
            now(),
          ],
        );
        await event(
          user,
          "complaint",
          id,
          "submitted",
          "投诉已提交，等待学校核实",
        );
        return unpack(await row("complaints", id));
      });
    },
    async complaintAction(user, id, action, input = {}) {
      return db.tx(async () => {
        const complaint = await row("complaints", id, true);
        await complaintAccess(user, complaint);
        if (action === "authorize") {
          requireRole(user, "school");
          if (complaint.status === "closed")
            throw new AppError("工单已结案", 409);
          const person = await row("users", input.userId);
          if (
            !["collector", "institution"].includes(person.role) ||
            !person.enabled
          )
            throw new AppError("请选择有效的相关工作人员");
          await db.run(
            "INSERT IGNORE INTO complaint_participants(complaint_id,user_id) VALUES(?,?)",
            [complaint.id, person.id],
          );
          await event(
            user,
            "complaint",
            complaint.id,
            "authorized",
            `授权 ${person.name} 查看和补充材料`,
          );
        } else if (action === "supplement") {
          if (complaint.status === "closed")
            throw new AppError("已结案工单不可继续追加", 409);
          const content = text(input.content, "补充说明", 2000),
            photos = await files.validate(user, input.photos || []);
          await db.run(
            "INSERT INTO complaint_messages(complaint_id,actor_id,kind,content,photos,created_at) VALUES(?,?,?,?,?,?)",
            [
              complaint.id,
              user.id,
              "supplement",
              content,
              JSON.stringify(photos),
              now(),
            ],
          );
          await event(
            user,
            "complaint",
            complaint.id,
            "supplemented",
            "追加说明与证据，原材料保留",
          );
        } else if (action === "resolve") {
          requireRole(user, "school");
          if (!["open", "appealed"].includes(complaint.status))
            throw new AppError("须等待用户确认或申请复核", 409);
          const reason = text(input.reason, "处理理由", 2000),
            response = text(input.response, "处理办法", 2000);
          await db.run(
            "INSERT INTO complaint_messages(complaint_id,actor_id,kind,content,photos,created_at) VALUES(?,?,?,?,?,?)",
            [
              complaint.id,
              user.id,
              complaint.status === "appealed"
                ? "review_resolution"
                : "resolution",
              `理由：${reason}\n办法：${response}`,
              "[]",
              now(),
            ],
          );
          await db.run(
            "UPDATE complaints SET status='awaiting_confirmation',handler_id=?,reason=?,response=?,updated_at=? WHERE id=?",
            [user.id, reason, response, now(), complaint.id],
          );
          await event(
            user,
            "complaint",
            complaint.id,
            "responded",
            "已反馈处理理由和办法，等待投诉人确认，尚未结案",
          );
        } else if (action === "confirm") {
          c.own(user, complaint);
          if (complaint.status !== "awaiting_confirmation")
            throw new AppError("当前没有待确认结果", 409);
          await db.run(
            "UPDATE complaints SET status='closed',confirmed_at=?,updated_at=? WHERE id=?",
            [now(), now(), complaint.id],
          );
          await event(
            user,
            "complaint",
            complaint.id,
            "closed",
            "投诉人确认认可结果，结案",
          );
        } else if (action === "appeal") {
          c.own(user, complaint);
          if (complaint.status !== "awaiting_confirmation" || complaint.appeal)
            throw new AppError("每笔投诉可申请一次复核", 409);
          const reason = text(input.reason, "复核理由", 2000);
          await db.run(
            "UPDATE complaints SET status='appealed',appeal=?,updated_at=? WHERE id=?",
            [reason, now(), complaint.id],
          );
          await db.run(
            "INSERT INTO complaint_messages(complaint_id,actor_id,kind,content,photos,created_at) VALUES(?,?,?,?,?,?)",
            [complaint.id, user.id, "appeal", reason, "[]", now()],
          );
          await event(
            user,
            "complaint",
            complaint.id,
            "appealed",
            "申请复核，原处理结果保留",
          );
        } else if (action === "adjust-points") {
          requireRole(user, "school");
          if (complaint.status === "closed")
            throw new AppError("已结案工单不能更正积分", 409);
          const delta = integer(input.delta, "更正积分", -100000, 100000),
            reason = text(input.reason, "更正依据", 1000);
          if (!delta) throw new AppError("更正积分不能为零");
          const operationHash = createHash("sha256")
            .update(text(input.operationId || input.requestKey, "操作标识", 80))
            .digest("hex")
            .slice(0, 32);
          await row("users", complaint.user_id, true);
          const result = await pointsAccount.adjustComplaint(
            complaint,
            delta,
            reason,
            operationHash,
          );
          if (result.changes)
            await event(
              user,
              "complaint",
              complaint.id,
              "points_corrected",
              `${delta} 分；${reason}`,
            );
        } else throw new AppError("未知操作", 404);
        return unpack(await row("complaints", complaint.id));
      });
    },
  };
}
