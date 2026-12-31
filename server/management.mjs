import { AppError, requireRole, publicUser, register } from "./auth.mjs";
import { hashPassword } from "./db.mjs";
import {
  CATEGORIES,
  CAMPUSES,
  clean,
  text,
  integer,
  decimal,
  choice,
  unpack,
} from "./domain.mjs";
export function management(c) {
  const { db, row, event, pointsAccount, now, files } = c;
  return {
    async updateProfile(user, input) {
      requireRole(
        user,
        "member",
        "collector",
        "institution",
        "school",
        "admin",
      );
      if ("role" in input || "enabled" in input || "approved" in input)
        throw new AppError("个人资料不能修改账号身份和权限", 403);
      return db.tx(async () => {
        await db.run("UPDATE users SET name=?,campus=?,contact=? WHERE id=?", [
          text(input.name, "姓名", 40),
          choice(input.campus, CAMPUSES, "校区"),
          text(input.contact, "联系方式", 100),
          user.id,
        ]);
        await event(
          user,
          "user",
          user.id,
          "profile_updated",
          "修改本人资料，身份保持不变",
        );
        return publicUser(await row("users", user.id));
      });
    },
    async users(user) {
      requireRole(user, "school", "admin");
      return db.all(
        `SELECT id,username,name,role,campus,contact,enabled,approved,created_at FROM users${user.role === "school" ? " WHERE role IN ('collector','institution')" : ""} ORDER BY id`,
      );
    },
    // 等待核验的注册申请：姓名、学号/工号、校园邮箱。
    async registrations(user) {
      requireRole(user, "school", "admin");
      return db.all(
        `SELECT u.id,u.username,u.name,u.campus,u.created_at,
           (SELECT e.subject FROM external_identities e WHERE e.user_id=u.id AND e.issuer='campus-email' LIMIT 1) AS email,
           (SELECT e.subject FROM external_identities e WHERE e.user_id=u.id AND e.issuer='campus-id' LIMIT 1) AS student_id
         FROM users u WHERE u.role='member' AND u.approved=0 AND u.enabled=1 ORDER BY u.id`,
      );
    },
    async reviewRegistration(user, id, input) {
      requireRole(user, "school", "admin");
      return db.tx(async () => {
        const target = await row("users", id, true);
        if (target.role !== "member" || target.approved || !target.enabled)
          throw new AppError("这份注册申请已经处理过", 409);
        if (input.approve === true) {
          await db.run("UPDATE users SET approved=1 WHERE id=?", [target.id]);
          await event(
            user,
            "user",
            target.id,
            "registration_approved",
            "学校核验通过，账号开通",
          );
        } else {
          const reason = text(input.reason, "不通过的原因", 300);
          // 停用账号并释放邮箱和学号，申请人核对后可以重新申请。
          await db.run("UPDATE users SET enabled=0 WHERE id=?", [target.id]);
          await db.run(
            "DELETE FROM external_identities WHERE user_id=? AND issuer IN ('campus-email','campus-id')",
            [target.id],
          );
          await event(user, "user", target.id, "registration_rejected", reason);
        }
        return publicUser(await row("users", target.id));
      });
    },
    async createUser(user, input) {
      requireRole(user, "admin");
      const role = choice(
        input.role,
        ["member", "collector", "institution", "school", "admin"],
        "角色",
      );
      return db.tx(async () => {
        const u = await register(db, input, now());
        await db.run("UPDATE users SET role=?,approved=? WHERE id=?", [
          role,
          role === "institution" ? 0 : 1,
          u.id,
        ]);
        if (role === "institution")
          await db.run(
            "INSERT INTO institution_profiles(user_id,contact,categories,qualification) VALUES(?,?,?,?)",
            [
              u.id,
              clean(input.contact).slice(0, 100),
              "[]",
              "待学校核实合作资格",
            ],
          );
        await event(user, "user", u.id, "created", `创建 ${role} 账号`);
        return publicUser(await row("users", u.id));
      });
    },
    async updateUser(user, id, input) {
      requireRole(user, "admin");
      return db.tx(async () => {
        const target = await row("users", id, true);
        if (target.id === user.id)
          throw new AppError("不能在此修改自己的管理权限");
        const role = choice(
            input.role,
            ["member", "collector", "institution", "school", "admin"],
            "角色",
          ),
          enabled = integer(input.enabled, "启用状态", 0, 1);
        if (
          target.role === "admin" &&
          (role !== "admin" || !enabled) &&
          (
            await db.get(
              "SELECT COUNT(*) AS n FROM users WHERE role='admin' AND enabled=1",
            )
          ).n <= 1
        )
          throw new AppError("至少保留一个可用管理员");
        await db.run(
          "UPDATE users SET role=?,enabled=?,approved=? WHERE id=?",
          [
            role,
            enabled,
            role === "institution" && target.role !== "institution"
              ? 0
              : target.approved,
            target.id,
          ],
        );
        if (role === "institution")
          await db.run(
            "INSERT IGNORE INTO institution_profiles(user_id,contact,categories,qualification) VALUES(?,?,?,?)",
            [target.id, target.contact, "[]", "待学校核实"],
          );
        await db.run("DELETE FROM sessions WHERE user_id=?", [target.id]);
        await event(
          user,
          "user",
          target.id,
          "updated",
          `角色 ${target.role} → ${role}；${enabled ? "启用" : "停用"}，已有记录保留`,
        );
        return publicUser(await row("users", target.id));
      });
    },
    async institutions(user) {
      requireRole(user, "school", "institution");
      return (
        await db.all(
          `SELECT u.id,u.name,u.username,u.enabled,u.approved,u.campus,p.contact,p.categories,p.qualification,p.proofs,p.active FROM users u JOIN institution_profiles p ON p.user_id=u.id WHERE u.role='institution'${user.role === "institution" ? " AND u.id=?" : ""}`,
          user.role === "institution" ? [user.id] : [],
        )
      ).map(unpack);
    },
    async saveInstitution(user, id, input) {
      requireRole(user, "school");
      return db.tx(async () => {
        const u = await row("users", id, true);
        if (u.role !== "institution") throw new AppError("该账号不是合作机构");
        const categories = [
          ...new Set(
            (input.categories || []).map((v) =>
              choice(v, CATEGORIES, "接收类别"),
            ),
          ),
        ];
        if (!categories.length) throw new AppError("至少选择一种接收类别");
        const name = text(input.name, "机构名称", 40),
          contact = text(input.contact, "机构联系人", 100),
          qualification = text(input.qualification, "合作资格与核实依据", 2000),
          proofs = await files.validate(user, input.proofs || []);
        await db.run("UPDATE users SET name=?,approved=? WHERE id=?", [
          name,
          input.approved === true ? 1 : 0,
          u.id,
        ]);
        await db.run(
          "INSERT INTO institution_profiles(user_id,contact,categories,qualification,proofs,active) VALUES(?,?,?,?,?,?) ON DUPLICATE KEY UPDATE contact=VALUES(contact),categories=VALUES(categories),qualification=VALUES(qualification),proofs=VALUES(proofs),active=VALUES(active)",
          [
            u.id,
            contact,
            JSON.stringify(categories),
            qualification,
            JSON.stringify(proofs),
            input.active === true ? 1 : 0,
          ],
        );
        await event(
          user,
          "institution",
          u.id,
          "updated",
          `${input.approved ? "资格已核实" : "资格待核实"}；${input.active ? "合作启用" : "合作暂停"}；历史处理记录保留`,
        );
        return (await this.institutions(user)).find((i) => i.id === u.id);
      });
    },
    async updateSettings(user, input) {
      requireRole(user, "school");
      const config = {
        reservationHours: integer(
          input.reservationHours,
          "领取有效小时",
          1,
          720,
        ),
        complaintDays: integer(input.complaintDays, "进度提醒天数", 1, 30),
      };
      if (
        !Array.isArray(input.rules) ||
        input.rules.length !== CATEGORIES.length ||
        new Set(input.rules.map((r) => r.category)).size !== CATEGORIES.length
      )
        throw new AppError("须为每一类物品提供一条积分规则");
      const rules = input.rules.map((r) => ({
        category: choice(r.category, CATEGORIES, "类别"),
        basis: choice(r.basis, ["quantity", "weight"], "计分依据"),
        rate: decimal(r.rate, "单位积分", 0, 10000),
      }));
      return db.tx(async () => {
        const lock = await db.get(
            "SELECT value FROM settings WHERE setting_key='pointRuleVersion' FOR UPDATE",
          ),
          version = Number(JSON.parse(lock.value)) + 1;
        for (const rule of rules)
          await db.run(
            "INSERT INTO point_rules(version,category,basis,rate,actor_id,created_at) VALUES(?,?,?,?,?,?)",
            [version, rule.category, rule.basis, rule.rate, user.id, now()],
          );
        for (const [k, v] of Object.entries({
          ...config,
          pointRuleVersion: version,
        }))
          await db.run(
            "INSERT INTO settings(setting_key,value) VALUES(?,?) ON DUPLICATE KEY UPDATE value=VALUES(value)",
            [k, JSON.stringify(v)],
          );
        await event(
          user,
          "settings",
          0,
          "updated",
          `积分规则 v${version} 生效，已发积分不自动重算`,
        );
        return { ...config, pointRuleVersion: version, rules: await c.rules() };
      });
    },
    async ruleHistory(user) {
      requireRole(user, "school");
      return db.all(
        "SELECT p.*,u.name AS actor FROM point_rules p LEFT JOIN users u ON u.id=p.actor_id ORDER BY p.version DESC,p.id",
      );
    },
    async changePassword(user, input) {
      const password = String(input.password || "");
      if (password.length < 10 || password.length > 128)
        throw new AppError("新密码须为 10–128 位");
      await db.tx(async () => {
        await db.run("UPDATE users SET password=? WHERE id=?", [
          await hashPassword(password),
          user.id,
        ]);
        await db.run("DELETE FROM sessions WHERE user_id=?", [user.id]);
        await event(
          user,
          "user",
          user.id,
          "password_changed",
          "密码更新，所有会话失效",
        );
      });
      return { message: "密码已更新，请重新登录" };
    },
    async activities(user) {
      requireRole(user, "member", "school");
      return (
        await db.all(
          `SELECT a.*,u.name AS participant,u.username,v.name AS verifier FROM activity_records a JOIN users u ON u.id=a.user_id JOIN users v ON v.id=a.verifier_id${user.role === "member" ? " WHERE a.user_id=?" : ""} ORDER BY a.id DESC`,
          user.role === "member" ? [user.id] : [],
        )
      ).map(unpack);
    },
    async recordActivity(user, input) {
      requireRole(user, "school");
      const participant = await db.get(
        "SELECT * FROM users WHERE username=? AND role='member' AND enabled=1",
        [clean(input.username)],
      );
      if (!participant) throw new AppError("未找到有效成员", 404);
      const code = text(input.activityCode, "活动编号", 60).toUpperCase();
      if (!/^[A-Z0-9_-]{3,60}$/.test(code))
        throw new AppError("活动编号格式无效");
      const points = integer(input.points, "活动积分", 0, 5000),
        note = text(input.note, "核实依据", 1000),
        proofs = await files.validate(user, input.proofs, true);
      return db.tx(async () => {
        await row("users", participant.id, true);
        if (
          await db.get(
            "SELECT id FROM activity_records WHERE user_id=? AND activity_code=?",
            [participant.id, code],
          )
        )
          throw new AppError("同一成员同一活动不可重复登记", 409);
        const { id } = await db.run(
          "INSERT INTO activity_records(user_id,activity_code,title,points,note,proofs,verifier_id,created_at) VALUES(?,?,?,?,?,?,?,?)",
          [
            participant.id,
            code,
            text(input.title, "活动名称", 100),
            points,
            note,
            JSON.stringify(proofs),
            user.id,
            now(),
          ],
        );
        await pointsAccount.awardActivity(
          participant.id,
          id,
          points,
          input.title,
        );
        await event(user, "activity", id, "confirmed", note);
        return { id, points };
      });
    },
    async voidActivity(user, id, input) {
      requireRole(user, "school");
      return db.tx(async () => {
        const a = await row("activity_records", id, true);
        if (a.status !== "confirmed")
          throw new AppError("该活动记录已撤销", 409);
        const reason = text(input.reason, "撤销依据", 1000);
        await row("users", a.user_id, true);
        await pointsAccount.reverseActivity(a, reason);
        await db.run("UPDATE activity_records SET status='voided' WHERE id=?", [
          a.id,
        ]);
        await event(user, "activity", a.id, "voided", reason);
        return { id: a.id, status: "voided" };
      });
    },
    async certificate(user) {
      requireRole(user, "member");
      const d = await db.get(
        "SELECT COUNT(*) AS count,COALESCE(SUM(actual_quantity),0) AS quantity,COALESCE(SUM(weight),0) AS weight FROM donations WHERE user_id=? AND confirmed_at IS NOT NULL AND status NOT IN ('voided','terminated')",
        [user.id],
      );
      return {
        ...d,
        name: user.name,
        campus: user.campus,
        number: `JXY-${user.id.toString().padStart(6, "0")}`,
        activities: (
          await db.get(
            "SELECT COUNT(*) AS n FROM activity_records WHERE user_id=? AND status='confirmed'",
            [user.id],
          )
        ).n,
        issuedAt: now(),
        notice: "课程系统参与记录，非学校官方认证证明。",
      };
    },
    async stats(user, filter = {}) {
      requireRole(user, "school");
      // 草稿不是业务数据，不计入任何统计。
      let condition = "d.status<>'draft'",
        args = [];
      if (filter.from) {
        condition += " AND d.created_at>=?";
        args.push(c.timestamp(filter.from));
      }
      if (filter.to) {
        condition += " AND d.created_at<=?";
        args.push(c.timestamp(filter.to));
      }
      if (filter.institutionId) {
        condition += " AND b.institution_id=?";
        args.push(integer(filter.institutionId, "机构编号"));
      }
      const from = `FROM donations d LEFT JOIN batch_items bi ON bi.donation_id=d.id AND bi.active=1 LEFT JOIN batches b ON b.id=bi.batch_id WHERE ${condition}`;
      const generatedAt = now();
      const { complaintDays } = await c.config();
      const day = 86400000;
      const at = Date.parse(generatedAt);
      const deadline = new Date(at - complaintDays * day).toISOString();
      const overdueBatches = (
        await db.all(
          `SELECT b.id,b.title,b.institution_id,u.name AS institution_name,
                b.received_at,p.status AS result_status
         FROM batches b LEFT JOIN users u ON u.id=b.institution_id
         LEFT JOIN process_results p ON p.id=(
           SELECT MAX(pr.id) FROM process_results pr WHERE pr.batch_id=b.id
         )
         WHERE b.status='received' AND b.received_at<?
         ORDER BY b.received_at,b.id`,
          [deadline],
        )
      ).map((batch) => ({
        ...batch,
        elapsedDays: Math.floor((at - Date.parse(batch.received_at)) / day),
      }));
      return {
        records: await db.all(
          `SELECT d.id,d.title,d.category,d.quantity,d.actual_quantity,d.weight,d.status,d.method,d.appointment,d.campus,d.location ${from} ORDER BY d.id DESC`,
          args,
        ),
        donations: await db.all(
          `SELECT d.status,COUNT(*) AS count,COALESCE(SUM(d.actual_quantity),0) AS quantity,COALESCE(SUM(d.weight),0) AS weight ${from} GROUP BY d.status`,
          args,
        ),
        categories: await db.all(
          `SELECT d.category,COUNT(*) AS count,SUM(d.actual_quantity) AS quantity,SUM(d.weight) AS weight ${from} AND d.confirmed_at IS NOT NULL AND d.status NOT IN ('voided','terminated') GROUP BY d.category`,
          args,
        ),
        routes: await db.all(
          `SELECT p.method AS route,COUNT(*) AS count,SUM(p.quantity) AS quantity FROM process_results p WHERE p.id IN (SELECT MAX(id) FROM process_results WHERE status='approved' AND progress='completed' GROUP BY batch_id) GROUP BY p.method`,
        ),
        claims: await db.all(
          "SELECT status,COUNT(*) AS count,SUM(quantity) AS quantity FROM reservations GROUP BY status",
        ),
        complaints: await db.all(
          "SELECT status,COUNT(*) AS count FROM complaints GROUP BY status",
        ),
        overdue: overdueBatches.length,
        overdueBatches,
        generatedAt,
        filter,
      };
    },
    async audit(user) {
      requireRole(user, "school", "admin");
      return db.all(
        // 草稿的保存与删除是提交者自己的事，不进入他人可见的审计列表。
        "SELECT e.*,u.name AS actor FROM events e LEFT JOIN users u ON u.id=e.actor_id WHERE e.action NOT IN ('draft_saved','draft_deleted') ORDER BY e.id DESC LIMIT 200",
      );
    },
    async mapIdentity(user, input) {
      requireRole(user, "admin");
      const target = await row("users", input.userId);
      await db.run(
        "INSERT INTO external_identities(issuer,subject,user_id) VALUES(?,?,?) ON DUPLICATE KEY UPDATE user_id=VALUES(user_id)",
        [
          text(input.issuer, "身份签发方", 80),
          text(input.subject, "外部身份标识", 160),
          target.id,
        ],
      );
      await event(
        user,
        "user",
        target.id,
        "identity_mapped",
        "维护外部身份映射，角色不从外部载荷读取",
      );
      return { userId: target.id };
    },
  };
}
