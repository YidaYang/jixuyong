import { AppError, requireRole } from "./auth.mjs";
import {
  CATEGORIES,
  CAMPUSES,
  CLASSIFICATIONS,
  clean,
  text,
  integer,
  decimal,
  choice,
  unpack,
  coordinates,
} from "./domain.mjs";

const changeStatuses = [
  "pending",
  "assigned",
  "assignment_rejected",
  "accepted",
  "pending_fixed",
];
const issueStatuses = [
  "assigned",
  "accepted",
  "pending_fixed",
  "awaiting_confirmation",
];
const assignStatuses = [
  "pending",
  "assigned",
  "assignment_rejected",
  "accepted",
];
const finalOrUnscheduled = [
  "draft",
  "submitted",
  "cancelled",
  "voided",
  "terminated",
];
const canCancel = (d) =>
  !d.confirmed_at &&
  (changeStatuses.includes(d.status) || d.status === "awaiting_confirmation");
const POSITION_STALE_MS = 2 * 60000,
  POSITION_EXPIRES_MS = 30 * 60000;
const canAssign = (d, activeCollector) =>
  d.method === "上门回收" &&
  assignStatuses.includes(d.status) &&
  (d.status !== "accepted" || !activeCollector);
// 交接已确认、还没分类，而负责的回收员已停用或转岗：学校可以改派他人完成分类。
const canReassignClassifier = (d, activeCollector) =>
  d.status === "collected" && !!d.confirmed_at && !activeCollector;

function availableActions(user, d) {
  const actions = [];
  const assigned = d.collector_id === user.id;
  if (
    d.status === "accepted" &&
    d.change_id &&
    d.proposer_id !== user.id &&
    (user.role === "member" || (user.role === "collector" && assigned))
  )
    actions.push("decide-change");
  if (user.role === "member") {
    if (d.status === "draft") actions.push("save", "submit", "delete");
    else if (!d.confirmed_at) actions.push("photos");
    if (["submitted", "cancelled"].includes(d.status)) actions.push("book");
    if (canCancel(d)) actions.push("cancel");
    if (changeStatuses.includes(d.status) && !d.change_id)
      actions.push("reschedule");
    if (d.status === "awaiting_confirmation" && !d.open_issues)
      actions.push("confirm", "dispute");
  }
  if (user.role === "collector") {
    const responsible = assigned || d.method === "定点回收";
    if (assigned && d.status === "assigned") actions.push("claim", "decline");
    if (
      responsible &&
      ["accepted", "pending_fixed"].includes(d.status) &&
      !d.open_issues
    )
      actions.push("handover");
    if (assigned && d.status === "accepted" && !d.change_id)
      actions.push("reschedule");
    // 上门行程：出发后提交者可以看到实时位置，到达后再当面交接。
    if (
      assigned &&
      d.status === "accepted" &&
      d.method === "上门回收" &&
      !d.open_issues
    )
      actions.push(d.departed_at && !d.arrived_at ? "arrive" : "depart");
    if (
      assigned &&
      d.status === "collected" &&
      d.confirmed_at &&
      !d.open_issues
    )
      actions.push("classify");
    if (responsible && issueStatuses.includes(d.status)) actions.push("issue");
  }
  if (user.role === "school") {
    if (
      canAssign(d, d.collector_active) ||
      canReassignClassifier(d, d.collector_active)
    )
      actions.push("assign");
    if (!d.batch_id && !finalOrUnscheduled.includes(d.status))
      actions.push("void");
  }
  return actions;
}

export function collection(c, notify) {
  const { db, row, now, event, files, own, validateAppointment } = c;
  const closePendingChange = (id) =>
    db.run(
      "UPDATE appointment_changes SET status='cancelled',decided_at=? WHERE donation_id=? AND status='pending'",
      [now(), id],
    );
  const closeIssues = (id, response) =>
    db.run(
      "UPDATE handover_issues SET status='resolved',decision='terminate',response=?,resolved_at=? WHERE donation_id=? AND status='open'",
      [response, now(), id],
    );
  const savePosition = (userId, spot) =>
    db.run(
      "REPLACE INTO collector_positions(user_id,lat,lng,updated_at) VALUES(?,?,?,?)",
      [userId, spot.lat, spot.lng, now()],
    );
  const hasIssue = async (id) =>
    !!(await db.get(
      "SELECT id FROM handover_issues WHERE donation_id=? AND status='open'",
      [id],
    ));
  const updateStatus = (id, status, note = "") =>
    db.run("UPDATE donations SET status=?,note=?,updated_at=? WHERE id=?", [
      status,
      note,
      now(),
      id,
    ]);
  const saveAppointment = async (d, a, status, collectorId = null) => {
    await db.run(
      "UPDATE donations SET method=?,appointment=?,campus=?,location=?,lat=?,lng=?,point_id=?,contact=?,status=?,collector_id=?,departed_at=NULL,arrived_at=NULL,updated_at=? WHERE id=?",
      [
        a.method,
        a.appointment,
        a.campus,
        a.location,
        a.lat ?? null,
        a.lng ?? null,
        a.pointId,
        a.contact,
        status,
        collectorId,
        now(),
        d.id,
      ],
    );
  };
  const fields = async (user, input, draft) => {
    if (draft)
      return {
        title: clean(input.title).slice(0, 80),
        category: CATEGORIES.includes(input.category) ? input.category : "",
        // 草稿可以先不填数量；填了就必须是整数，不能让 1.5 被数据库悄悄四舍五入成 2。
        quantity: [undefined, null, "", 0, "0"].includes(input.quantity)
          ? 0
          : integer(input.quantity, "数量", 1, 500),
        description: clean(input.description).slice(0, 1000),
        preference: clean(input.preference).slice(0, 40),
        photos: await files.validate(user, input.photos || [], false, true),
        campus: CAMPUSES.includes(input.campus) ? input.campus : "四平路校区",
      };
    return {
      title: text(input.title, "物品名称", 80),
      category: choice(input.category, CATEGORIES, "类别"),
      quantity: integer(input.quantity, "数量", 1, 500),
      description: text(input.description, "物品说明", 1000),
      preference: choice(
        input.preference,
        ["优先共享", "优先捐赠", "接受合理调配"],
        "处理偏好",
      ),
      photos: await files.validate(user, input.photos || [], false, true),
      campus: choice(input.campus || user.campus, CAMPUSES, "校区"),
    };
  };
  async function donations(user, filter = {}, donationId) {
    requireRole(user, "member", "collector", "institution", "school");
    let condition = "1=1",
      args = [];
    if (user.role === "member") {
      condition = "d.user_id=?";
      args = [user.id];
    }
    if (user.role === "collector") {
      condition = `(d.collector_id=? OR d.point_id IN (SELECT id FROM collection_points WHERE JSON_CONTAINS(staff_ids,CAST(? AS JSON)))) AND d.status NOT IN ('draft','submitted')`;
      args = [user.id, JSON.stringify(user.id)];
    }
    if (user.role === "institution") {
      condition = "b.institution_id=?";
      args = [user.id];
    }
    // 草稿只属于提交者本人，其他角色的列表里一律不出现。
    if (user.role !== "member") condition = `(${condition}) AND d.status<>'draft'`;
    if (user.role === "school" && filter.from) {
      condition += " AND d.created_at>=?";
      args.push(c.timestamp(filter.from));
    }
    if (user.role === "school" && filter.to) {
      condition += " AND d.created_at<=?";
      args.push(c.timestamp(filter.to));
    }
    if (user.role === "school" && filter.institutionId) {
      condition += " AND b.institution_id=?";
      args.push(integer(filter.institutionId, "机构编号"));
    }
    if (donationId !== undefined) {
      condition += " AND d.id=?";
      args.push(integer(donationId, "编号", 1, Number.MAX_SAFE_INTEGER));
    }
    const rows = await db.all(
      `SELECT d.*,u.name AS donor_name,co.name AS collector_name,co.contact AS collector_contact,cp.name AS point_name,(SELECT COUNT(*) FROM events ev WHERE ev.entity='donation' AND ev.entity_id=d.id) AS revision,b.id AS batch_id,b.status AS batch_status,i.name AS institution_name,pr.result,pr.method AS process_method,pr.proofs,pr.reviewed_at AS processed_at,
    COALESCE(co.enabled=1 AND co.role='collector',0) AS collector_active,
    (SELECT COUNT(*) FROM handover_issues h WHERE h.donation_id=d.id AND h.status='open') AS open_issues,
    ac.id AS change_id,ac.proposer_id,ac.proposal,ac.reason AS change_reason
    FROM donations d JOIN users u ON u.id=d.user_id LEFT JOIN users co ON co.id=d.collector_id LEFT JOIN collection_points cp ON cp.id=d.point_id
    LEFT JOIN batch_items bi ON bi.donation_id=d.id AND bi.active=1 LEFT JOIN batches b ON b.id=bi.batch_id LEFT JOIN users i ON i.id=b.institution_id
    LEFT JOIN process_results pr ON pr.id=(SELECT MAX(p.id) FROM process_results p WHERE p.batch_id=b.id AND p.status='approved')
    LEFT JOIN appointment_changes ac ON ac.id=(SELECT MAX(a.id) FROM appointment_changes a WHERE a.donation_id=d.id AND a.status='pending')
    WHERE ${condition} ORDER BY d.id DESC`,
      args,
    );
    return rows.map((d) => {
      if (user.role === "institution") {
        for (const key of [
          "contact",
          "location",
          "lat",
          "lng",
          "departed_at",
          "arrived_at",
          "donor_name",
          "user_id",
          "collector_contact",
          "handover_photos",
        ])
          delete d[key];
      }
      const donation = unpack(d);
      if (donationId !== undefined)
        donation.available_actions = availableActions(user, donation);
      delete donation.collector_active;
      return donation;
    });
  }
  return {
    donations,
    async donationDetails(user, id) {
      const [donation] = await donations(user, {}, id);
      if (!donation) throw new AppError("记录不存在或无权查看", 404);
      return donation;
    },
    async createDonation(user, input) {
      requireRole(user, "member");
      const draft = input.draft === true;
      const v = await fields(user, input, draft);
      return db.tx(async () => {
        const { id } = await db.run(
          "INSERT INTO donations(user_id,title,category,quantity,description,photos,preference,campus,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
          [
            user.id,
            v.title,
            v.category,
            v.quantity,
            v.description,
            JSON.stringify(v.photos),
            v.preference,
            v.campus,
            draft ? "draft" : "submitted",
            now(),
            now(),
          ],
        );
        await event(
          user,
          "donation",
          id,
          draft ? "draft_saved" : "submitted",
          draft ? "保存旧物草稿" : "提交旧物信息，尚未预约",
        );
        return unpack(await row("donations", id));
      });
    },
    // 草稿没有进入任何流程，本人可以直接删除，随草稿上传的照片一并清掉。
    async deleteDraft(user, id) {
      requireRole(user, "member");
      const photos = await db.tx(async () => {
        const d = await row("donations", id, true);
        own(user, d);
        if (d.status !== "draft")
          throw new AppError(
            "只有草稿可以删除；已提交的旧物请取消预约，或联系学校撤销",
            409,
          );
        await db.run("DELETE FROM donations WHERE id=? AND status='draft'", [
          d.id,
        ]);
        await event(user, "donation", d.id, "draft_deleted", "删除旧物草稿");
        return unpack(d).photos || [];
      });
      await files.discard(user, photos);
      return { id: Number(id), deleted: true };
    },
    async donationAction(user, id, action, input = {}) {
      requireRole(user, "member", "collector", "school");
      // 事务提交后再清理：草稿里被移除、已经没人引用的照片。
      const dropped = [];
      const result = await db.tx(async () => {
        const d = await row("donations", id, true);
        if (d.status === "draft" && d.user_id !== user.id)
          throw new AppError("记录不存在或无权查看", 404);
        if (action === "save" || action === "submit") {
          requireRole(user, "member");
          own(user, d);
          if (d.status !== "draft") throw new AppError("仅草稿可以编辑", 409);
          // 页面带上它打开草稿时的版本（已有的操作记录条数）；别处已经保存过新内容，
          // 就不让旧页面覆盖。也接受按保存时间比对的 baseUpdatedAt。
          const revision = (
            await db.get(
              "SELECT COUNT(*) AS n FROM events WHERE entity='donation' AND entity_id=?",
              [d.id],
            )
          ).n;
          if (
            (input.baseRevision !== undefined &&
              input.baseRevision !== "" &&
              Number(input.baseRevision) !== revision) ||
            (input.baseUpdatedAt && input.baseUpdatedAt !== d.updated_at)
          )
            throw new AppError(
              "这份草稿刚在别的页面保存过。请关闭后重新打开，在最新内容上修改",
              409,
            );
          const v = await fields(user, input, action === "save");
          const kept = new Set(v.photos.map((photo) => photo?.url ?? photo));
          dropped.push(
            ...(unpack(d).photos || []).filter(
              (photo) => !kept.has(photo?.url ?? photo),
            ),
          );
          await db.run(
            "UPDATE donations SET title=?,category=?,quantity=?,description=?,photos=?,preference=?,campus=?,status=?,updated_at=? WHERE id=?",
            [
              v.title,
              v.category,
              v.quantity,
              v.description,
              JSON.stringify(v.photos),
              v.preference,
              v.campus,
              action === "save" ? "draft" : "submitted",
              now(),
              d.id,
            ],
          );
          await event(
            user,
            "donation",
            d.id,
            action === "save" ? "draft_saved" : "submitted",
            "保存旧物信息",
          );
        } else if (action === "photos") {
          requireRole(user, "member");
          own(user, d);
          if (d.confirmed_at)
            throw new AppError("交接确认后不能修改原始照片", 409);
          const photos = await files.validate(
            user,
            input.photos || [],
            false,
            true,
          );
          if (photos.length + unpack(d).handover_photos.length > 5)
            throw new AppError("单个订单的旧物与交接照片合计不得超过 5 张");
          await db.run(
            "UPDATE donations SET photos=?,updated_at=? WHERE id=?",
            [JSON.stringify(photos), now(), d.id],
          );
          await event(
            user,
            "donation",
            d.id,
            "photos_updated",
            "调整旧物照片，原操作记录保留",
          );
        } else if (action === "book") {
          requireRole(user, "member");
          own(user, d);
          if (!["submitted", "cancelled"].includes(d.status))
            throw new AppError("该提交单已有有效预约或已交接", 409);
          const a = await validateAppointment(d, input);
          await saveAppointment(
            d,
            a,
            a.method === "上门回收" ? "pending" : "pending_fixed",
          );
          // 重新预约是一次新的交接：上一次取消前登记的实物数据不再沿用。
          await db.run(
            "UPDATE donations SET actual_quantity=NULL,weight=NULL,handover_photos=NULL,note=NULL WHERE id=?",
            [d.id],
          );
          await event(
            user,
            "donation",
            d.id,
            "booked",
            `${a.method} · ${a.appointment} · ${a.location}`,
          );
        } else if (action === "assign") {
          requireRole(user, "school");
          const previousCollector = d.collector_id
              ? await row("users", d.collector_id)
              : null,
            previousActive =
              !!previousCollector?.enabled &&
              previousCollector.role === "collector";
          if (d.status === "collected" && d.confirmed_at) {
            if (previousActive)
              throw new AppError("原回收员仍可用，应由其完成分类", 409);
            const collector = await row("users", input.collectorId);
            if (collector.role !== "collector" || !collector.enabled)
              throw new AppError("回收员无效或已停用");
            await db.run(
              "UPDATE donations SET collector_id=?,updated_at=? WHERE id=?",
              [collector.id, now(), d.id],
            );
            const notice = await event(
              user,
              "donation",
              d.id,
              "reassigned",
              `交接已确认，改由 ${collector.name} 完成分类；${clean(input.reason)}`,
            );
            await notify(notice, [collector.id]);
            return unpack(await row("donations", d.id));
          }
          if (d.method !== "上门回收" || !assignStatuses.includes(d.status))
            throw new AppError("仅有效上门预约可以派单，固定投放不派单", 409);
          if (
            !canAssign(
              d,
              previousCollector?.enabled &&
                previousCollector.role === "collector",
            )
          )
            throw new AppError(
              "已接单且人员仍可用，需双方改约或先处理异常",
              409,
            );
          const collector = await row("users", input.collectorId);
          if (collector.role !== "collector" || !collector.enabled)
            throw new AppError("回收员无效或已停用");
          await db.run(
            "UPDATE donations SET collector_id=?,status='assigned',departed_at=NULL,arrived_at=NULL,updated_at=? WHERE id=?",
            [collector.id, now(), d.id],
          );
          await closePendingChange(d.id);
          await event(
            user,
            "donation",
            d.id,
            "assigned",
            `指定回收员：${collector.name}；${clean(input.reason)}`,
          );
        } else if (action === "claim" || action === "decline") {
          requireRole(user, "collector");
          if (d.collector_id !== user.id || d.status !== "assigned")
            throw new AppError("只能接取或拒绝分配给自己的上门任务", 409);
          if (action === "decline") {
            await updateStatus(
              d.id,
              "assignment_rejected",
              text(input.reason, "拒单原因", 500),
            );
            await event(
              user,
              "donation",
              d.id,
              "assignment_rejected",
              input.reason,
            );
          } else {
            await updateStatus(d.id, "accepted");
            await event(
              user,
              "donation",
              d.id,
              "claimed",
              "回收员接单，用户可查看人员信息",
            );
          }
        } else if (action === "depart" || action === "arrive") {
          requireRole(user, "collector");
          if (
            d.collector_id !== user.id ||
            d.status !== "accepted" ||
            d.method !== "上门回收"
          )
            throw new AppError("只有本人已接单的上门任务可以更新行程", 409);
          if (await hasIssue(d.id))
            throw new AppError("交接异常尚未由学校处理", 409);
          const onTheWay = d.departed_at && !d.arrived_at;
          if (action === "depart") {
            if (onTheWay) throw new AppError("已经在前往途中", 409);
            await db.run(
              "UPDATE donations SET departed_at=?,arrived_at=NULL,updated_at=? WHERE id=?",
              [now(), now(), d.id],
            );
            const start = coordinates(input, "当前位置");
            if (start.lat !== null) await savePosition(user.id, start);
            const notice = await event(
              user,
              "donation",
              d.id,
              "departed",
              "回收员已出发，可在详情里查看实时位置",
            );
            await notify(notice, [d.user_id]);
          } else {
            if (!onTheWay) throw new AppError("请先点出发，再登记到达", 409);
            await db.run(
              "UPDATE donations SET arrived_at=?,updated_at=? WHERE id=?",
              [now(), now(), d.id],
            );
            const notice = await event(
              user,
              "donation",
              d.id,
              "arrived",
              "回收员已到达约定地点",
            );
            await notify(notice, [d.user_id]);
          }
        } else if (action === "reschedule") {
          requireRole(user, "member", "collector");
          if (user.role === "member") own(user, d);
          else if (d.collector_id !== user.id)
            throw new AppError("只能修改自己的任务", 403);
          if (!changeStatuses.includes(d.status))
            throw new AppError("已登记交接后不能直接改约", 409);
          const a = await validateAppointment(d, input),
            reason = text(input.reason || "申请修改预约", "改约说明", 500);
          if (
            await db.get(
              "SELECT id FROM appointment_changes WHERE donation_id=? AND status='pending'",
              [d.id],
            )
          )
            throw new AppError("已有待确认的改约申请，请先处理", 409);
          if (d.status === "accepted") {
            await db.run(
              "INSERT INTO appointment_changes(donation_id,proposer_id,proposal,reason,created_at) VALUES(?,?,?,?,?)",
              [d.id, user.id, JSON.stringify(a), reason, now()],
            );
            const notice = await event(
              user,
              "donation",
              d.id,
              "change_requested",
              "已申请改约，确认前仍按原安排执行",
            );
            await notify(notice, [
              user.role === "member" ? d.collector_id : d.user_id,
            ]);
          } else {
            if (user.role === "collector")
              throw new AppError("只有已接单任务可以由回收员发起改约", 409);
            await saveAppointment(
              d,
              a,
              a.method === "上门回收" ? "pending" : "pending_fixed",
            );
            await event(user, "donation", d.id, "rescheduled", reason);
          }
        } else if (action === "decide-change") {
          const change = await db.get(
            "SELECT * FROM appointment_changes WHERE donation_id=? AND status='pending' ORDER BY id DESC LIMIT 1 FOR UPDATE",
            [d.id],
          );
          if (!change || d.status !== "accepted")
            throw new AppError("没有可处理的改约申请", 409);
          if (
            change.proposer_id === user.id ||
            ![d.user_id, d.collector_id].includes(user.id)
          )
            throw new AppError("须由另一方确认改约", 403);
          const accept = input.accept === true;
          if (accept) {
            const a = await validateAppointment(d, JSON.parse(change.proposal));
            await saveAppointment(
              d,
              a,
              a.method === "上门回收" ? "accepted" : "pending_fixed",
              a.method === "上门回收" ? d.collector_id : null,
            );
          }
          await db.run(
            "UPDATE appointment_changes SET status=?,decided_at=? WHERE id=?",
            [accept ? "accepted" : "rejected", now(), change.id],
          );
          const notice = await event(
            user,
            "donation",
            d.id,
            accept ? "change_accepted" : "change_rejected",
            accept ? "双方同意，新安排生效" : "不同意改约，原安排继续有效",
          );
          await notify(notice, [d.user_id, d.collector_id]);
        } else if (action === "cancel") {
          requireRole(user, "member");
          own(user, d);
          if (!canCancel(d)) throw new AppError("仅交接完成前可取消预约", 409);
          const reason = text(input.reason, "取消原因", 500);
          await updateStatus(d.id, "cancelled", reason);
          await closePendingChange(d.id);
          await closeIssues(d.id, "提交者已取消预约，异常随预约一并关闭");
          const notice = await event(
            user,
            "donation",
            d.id,
            "cancelled",
            reason,
          );
          const recipients = d.collector_id
            ? [d.collector_id]
            : d.point_id
              ? unpack(await row("collection_points", d.point_id)).staff_ids
              : [];
          await notify(notice, recipients);
        } else if (action === "handover") {
          requireRole(user, "collector");
          await c.canDonation(user, d);
          if (!["accepted", "pending_fixed"].includes(d.status))
            throw new AppError("任务尚未接单或当前状态不能登记交接", 409);
          if (await hasIssue(d.id))
            throw new AppError("交接异常尚未由学校处理", 409);
          const quantity = integer(input.quantity, "实际数量", 1, 500),
            weight = decimal(input.weight, "实际重量"),
            photos = await files.validate(user, input.photos, true, true),
            note = clean(input.note).slice(0, 1000);
          if (photos.length + unpack(d).photos.length > 5)
            throw new AppError(
              "单个订单的旧物与交接照片合计不得超过 5 张，请提交者先调整原始照片",
            );
          if (quantity !== d.quantity && !note)
            throw new AppError("数量不符时必须说明差异");
          await db.run(
            "UPDATE donations SET actual_quantity=?,weight=?,handover_photos=?,collector_id=?,note=?,status='awaiting_confirmation',updated_at=? WHERE id=?",
            [
              quantity,
              weight,
              JSON.stringify(photos),
              user.id,
              note,
              now(),
              d.id,
            ],
          );
          await closePendingChange(d.id);
          await event(
            user,
            "donation",
            d.id,
            "handover",
            `登记实物 ${quantity} 件 / ${weight} kg；${note}`,
          );
        } else if (action === "confirm" || action === "dispute") {
          requireRole(user, "member");
          own(user, d);
          if (d.status !== "awaiting_confirmation")
            throw new AppError("当前没有待确认交接", 409);
          if (await hasIssue(d.id)) throw new AppError("交接异常尚未处理", 409);
          if (action === "dispute") {
            await updateStatus(
              d.id,
              d.method === "上门回收" ? "accepted" : "pending_fixed",
              text(input.reason, "异议原因", 1000),
            );
            await event(user, "donation", d.id, "disputed", input.reason);
          } else {
            await db.run(
              "UPDATE donations SET status='collected',confirmed_at=?,updated_at=? WHERE id=?",
              [now(), now(), d.id],
            );
            await event(
              user,
              "donation",
              d.id,
              "confirmed",
              "双方已确认交接，等待回收员分类，尚未发放积分",
            );
          }
        } else if (action === "classify") {
          requireRole(user, "collector");
          if (d.collector_id !== user.id)
            throw new AppError("只能分类本人完成交接的物品", 403);
          if (d.status !== "collected" || !d.confirmed_at)
            throw new AppError("必须先双方确认交接，且不可重复分类计分", 409);
          if (await hasIssue(d.id))
            throw new AppError("异常未解决，不能分类", 409);
          const classification = choice(
              input.classification,
              CLASSIFICATIONS,
              "分类",
            ),
            route =
              classification === "需要维修"
                ? "维修"
                : classification === "材料回收"
                  ? "材料回收"
                  : "公益";
          const reward = await c.pointsAccount.donationReward(d);
          if (!reward) throw new AppError("该类别尚未配置积分规则");
          const { rule, points } = reward;
          await row("users", d.user_id, true);
          await db.run(
            "UPDATE donations SET status='classified',classification=?,route=?,classified_at=?,rule_snapshot=?,reward_points=?,updated_at=? WHERE id=?",
            [
              classification,
              route,
              now(),
              JSON.stringify(rule),
              points,
              now(),
              d.id,
            ],
          );
          await c.pointsAccount.awardDonation(d, reward);
          await event(
            user,
            "donation",
            d.id,
            "classified",
            `${classification}；按生效规则 v${rule.version} 发放 ${points} 分`,
          );
        } else if (action === "issue") {
          requireRole(user, "collector");
          await c.canDonation(user, d);
          if (!issueStatuses.includes(d.status))
            throw new AppError("当前状态不能登记交接异常", 409);
          const content = text(input.reason, "异常说明", 1000),
            photos = await files.validate(user, input.photos || []);
          await db.run(
            "INSERT INTO handover_issues(donation_id,reporter_id,content,photos,created_at) VALUES(?,?,?,?,?)",
            [d.id, user.id, content, JSON.stringify(photos), now()],
          );
          await event(user, "donation", d.id, "issue", content);
        } else if (action === "void") {
          requireRole(user, "school");
          if (finalOrUnscheduled.includes(d.status))
            throw new AppError("当前记录无需撤销", 409);
          if (
            await db.get(
              "SELECT id FROM batch_items WHERE donation_id=? AND active=1",
              [d.id],
            )
          )
            throw new AppError(
              "该物品已加入批次，请先处理批次，不能直接撤销来源",
              409,
            );
          const reason = text(input.reason, "撤销原因", 1000);
          await row("users", d.user_id, true);
          await c.pointsAccount.reverseDonation(d, reason);
          await closePendingChange(d.id);
          await closeIssues(d.id, "学校已撤销该记录，异常随之关闭");
          await updateStatus(d.id, "voided", reason);
          await event(user, "donation", d.id, "voided", reason);
        } else throw new AppError("未知操作", 404);
        return unpack(await row("donations", d.id));
      });
      if (dropped.length) await files.discard(user, dropped);
      return result;
    },
    // 回收员在上门途中上报位置。没有进行中的行程时不保存，页面据此停止上报。
    async reportPosition(user, input) {
      requireRole(user, "collector");
      const spot = coordinates(input, "当前位置");
      if (spot.lat === null) throw new AppError("缺少当前位置");
      const trip = await db.get(
        "SELECT id FROM donations WHERE collector_id=? AND status='accepted' AND method='上门回收' AND departed_at IS NOT NULL LIMIT 1",
        [user.id],
      );
      if (!trip) return { tracking: false };
      await savePosition(user.id, spot);
      return { tracking: true };
    },
    // 行程进度：只在“已出发、尚未交接”期间给出回收员位置，且只取本次出发之后上报的。
    async track(user, id) {
      requireRole(user, "member", "collector", "school");
      const d = await row("donations", id);
      await c.canDonation(user, d);
      const live =
        d.status === "accepted" && d.method === "上门回收" && !!d.departed_at;
      const position = live
        ? await db.get(
            "SELECT lat,lng,updated_at FROM collector_positions WHERE user_id=? AND updated_at>=?",
            [d.collector_id, d.departed_at],
          )
        : null;
      // 位置超过 2 分钟没更新标记为“不新鲜”；满 30 分钟就不再当作当前位置返回，只告知最后更新时间。
      const age = position
          ? Date.parse(now()) - Date.parse(position.updated_at)
          : null,
        expired = age !== null && age >= POSITION_EXPIRES_MS;
      return {
        status: d.status,
        departed_at: live ? d.departed_at : null,
        arrived_at: live ? d.arrived_at : null,
        destination:
          d.lat === null || d.lng === null ? null : { lat: d.lat, lng: d.lng },
        collector:
          position && !expired
            ? { ...position, stale: age >= POSITION_STALE_MS }
            : null,
        last_seen_at: position?.updated_at ?? null,
        position_expired: expired,
      };
    },
    async timeline(user, id) {
      const d = await row("donations", id);
      await c.canDonation(user, d);
      const all = await db.all(
        `SELECT e.action,e.detail,e.created_at,COALESCE(u.name,'系统') AS actor FROM events e LEFT JOIN users u ON u.id=e.actor_id WHERE (e.entity='donation' AND e.entity_id=?) OR (e.entity='batch' AND e.entity_id IN (SELECT batch_id FROM batch_items WHERE donation_id=?)) ORDER BY e.id`,
        [d.id, d.id],
      );
      // 提交前存草稿的记录只给本人看。
      return d.user_id === user.id
        ? all
        : all.filter((entry) => entry.action !== "draft_saved");
    },
    async pointsLocations(user) {
      requireRole(user, "member", "collector", "school");
      const rows = await db.all(
        `SELECT * FROM collection_points${user.role === "member" ? " WHERE enabled=1" : ""} ORDER BY id`,
      );
      return rows.map((p) => {
        if (user.role === "member") delete p.staff_ids;
        return unpack(p);
      });
    },
    // 未登录也能看的点位信息：不含联系人和工作人员。
    async publicPoints() {
      return (
        await db.all(
          "SELECT id,name,campus,location,hours,open_time,close_time,categories,lat,lng FROM collection_points WHERE enabled=1 ORDER BY id",
        )
      ).map(unpack);
    },
    async saveLocation(user, id, input) {
      requireRole(user, "school");
      const categories = (input.categories || []).map((v) =>
          choice(v, CATEGORIES, "接收类别"),
        ),
        staff = (input.staffIds || []).map((v) => integer(v, "工作人员编号"));
      if (!categories.length || !staff.length)
        throw new AppError("至少选择一类物品和一名点位工作人员");
      for (const uid of staff) {
        const u = await row("users", uid);
        if (u.role !== "collector" || !u.enabled)
          throw new AppError("点位人员必须是启用的回收员");
      }
      const open = text(input.openTime, "开放时间", 5),
        close = text(input.closeTime, "结束时间", 5);
      if (
        !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(open) ||
        !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(close) ||
        open >= close ||
        close > "23:59"
      )
        throw new AppError("开放时间须为有效的同日 HH:mm 时间范围");
      const spot = coordinates(input, "点位位置");
      return db.tx(async () => {
        const values = [
          text(input.name, "点位名称", 80),
          choice(input.campus, CAMPUSES, "校区"),
          text(input.location, "位置", 200),
          text(input.contact, "联系人", 100),
          `${open}–${close}`,
          open,
          close,
          JSON.stringify(categories),
          JSON.stringify(staff),
          input.enabled === false ? 0 : 1,
          spot.lat,
          spot.lng,
        ];
        let key = id;
        if (id) {
          await row("collection_points", id, true);
          await db.run(
            "UPDATE collection_points SET name=?,campus=?,location=?,contact=?,hours=?,open_time=?,close_time=?,categories=?,staff_ids=?,enabled=?,lat=?,lng=? WHERE id=?",
            [...values, id],
          );
        } else
          key = (
            await db.run(
              "INSERT INTO collection_points(name,campus,location,contact,hours,open_time,close_time,categories,staff_ids,enabled,lat,lng,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
              [...values, now()],
            )
          ).id;
        await event(
          user,
          "location",
          Number(key),
          "updated",
          "维护回收点资料和开放状态",
        );
        return unpack(await row("collection_points", key));
      });
    },
    async handoverIssues(user) {
      requireRole(user, "school", "collector");
      return (
        await db.all(
          `SELECT h.*,d.title,u.name AS reporter FROM handover_issues h JOIN donations d ON d.id=h.donation_id JOIN users u ON u.id=h.reporter_id${user.role === "collector" ? " WHERE h.reporter_id=?" : ""} ORDER BY h.id DESC`,
          user.role === "collector" ? [user.id] : [],
        )
      ).map(unpack);
    },
    async resolveIssue(user, id, input) {
      requireRole(user, "school");
      return db.tx(async () => {
        const h = await row("handover_issues", id, true);
        if (h.status !== "open") throw new AppError("异常已经处理", 409);
        const d = await row("donations", h.donation_id, true),
          decision = choice(
            input.decision,
            ["continue", "terminate"],
            "处理决定",
          ),
          response = text(input.response, "核实理由和处理结果", 1500);
        await db.run(
          "UPDATE handover_issues SET status='resolved',decision=?,response=?,handler_id=?,resolved_at=? WHERE id=?",
          [decision, response, user.id, now(), h.id],
        );
        if (
          decision === "terminate" &&
          !["cancelled", "voided", "terminated"].includes(d.status)
        ) {
          await closePendingChange(d.id);
          await updateStatus(d.id, "terminated", response);
        }
        await event(
          user,
          "donation",
          d.id,
          "issue_resolved",
          `${decision === "continue" ? "继续办理" : "终止任务"}：${response}`,
        );
        return unpack(await row("handover_issues", h.id));
      });
    },
  };
}
