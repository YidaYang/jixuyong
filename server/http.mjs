import express from "express";
import { createServer } from "node:http";
import {
  createHash,
  createHmac,
  timingSafeEqual,
  randomUUID,
} from "node:crypto";
import { appendFile, mkdir, statfs } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { openDatabase, seedDatabase } from "./db.mjs";
import {
  AppError,
  authenticate,
  login,
  register,
  requireRole,
  tokenHash,
  verifyPassword,
  issueSession,
} from "./auth.mjs";
import { createFiles } from "./files.mjs";
import { createService } from "./service.mjs";
import { text, decimal, mapSettings } from "./domain.mjs";
import { createPlaces, geocoderSettings } from "./places.mjs";
import { createMailer, mailSettings } from "./mail.mjs";
import {
  createRegistration,
  registrationSettings,
  EMAIL_ISSUER,
  ID_ISSUER,
} from "./registration.mjs";

const publicRoot = fileURLToPath(new URL("../public/", import.meta.url));
const sessionCookieName = (req) =>
  req.windowApiPath ? "jxy_window_session" : "jxy_session";
function token(req) {
  const prefix = sessionCookieName(req) + "=";
  return (req.headers.cookie || "")
    .split(";")
    .map((v) => v.trim())
    .find((v) => v.startsWith(prefix))
    ?.slice(prefix.length);
}
export async function createApp({
  databaseUrl,
  uploadsDirectory = "./data/uploads",
  demo = true,
  adminPassword,
  clock = () => new Date(),
  secureCookie = false,
  integrationKey = process.env.INTEGRATION_KEY,
  map = mapSettings(),
  geocoder = geocoderSettings(),
  mailer = createMailer(mailSettings()),
  registration: registrationOptions = registrationSettings(),
  trustProxy = false,
} = {}) {
  const db = await openDatabase(databaseUrl);
  await seedDatabase(db, { demo, adminPassword, now: clock().toISOString() });
  const files = createFiles(db, { directory: uploadsDirectory, clock });
  const places = createPlaces({ ...geocoder, clock });
  const registration = createRegistration({
    db,
    mailer,
    clock,
    demo,
    domains: registrationOptions.domains,
  });
  const service = await createService(db, files, {
    clock,
    demo,
    map: { ...map, search: places.enabled },
  });
  const app = express();
  app.disable("x-powered-by");
  // 经过反向代理时按代理层数取真实来源地址，否则所有人共用代理的地址被一起限流。
  if (trustProxy) app.set("trust proxy", trustProxy);
  const tileSources = map.origins.length ? " " + map.origins.join(" ") : "";
  const attempts = new Map();
  const forgive = (req, kind) => {
    const entry = attempts.get(kind + req.ip);
    if (entry && entry.n > 0) entry.n--;
  };
  const input = (req) => {
    if (!req.body || typeof req.body !== "object" || Array.isArray(req.body))
      throw new AppError("JSON 请求体格式不正确");
    return req.body;
  };
  const throttle = (req, kind, limit) => {
    const key = kind + req.ip,
      time = clock().getTime(),
      entry = attempts.get(key);
    const next =
      entry && entry.until > time ? entry : { n: 0, until: time + 15 * 60000 };
    attempts.set(key, next);
    if (++next.n > limit) throw new AppError("操作频繁，请 15 分钟后重试", 429);
    if (attempts.size > 10000)
      for (const [k, v] of attempts) if (v.until < time) attempts.delete(k);
  };
  const cookie = (req, value) =>
    `${sessionCookieName(req)}=${value}; HttpOnly; SameSite=Strict; Path=${req.windowApiPath || "/"}; Max-Age=${value ? 43200 : 0}${secureCookie ? "; Secure" : ""}`;
  app.use((req, res, next) => {
    res.set({
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "same-origin",
      "X-Frame-Options": "DENY",
      "Content-Security-Policy":
        `default-src 'self'; img-src 'self' data:${tileSources}; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`,
      "Permissions-Policy": "geolocation=(self), camera=(), microphone=()",
      "X-Request-ID": randomUUID(),
    });
    if (
      ["POST", "PUT", "PATCH", "DELETE"].includes(req.method) &&
      req.headers.origin
    ) {
      let host;
      try {
        host = new URL(req.headers.origin).host;
      } catch {
        return next(new AppError("来源无效", 403));
      }
      if (host !== req.headers.host)
        return next(new AppError("不接受跨站请求", 403, "CSRF_BLOCKED"));
    }
    next();
  });
  const routes = express.Router();
  app.use(
    /^\/w\/[0-9a-f]{32}(?=\/api\/)/,
    (req, res, next) => {
      req.windowApiPath = req.baseUrl + "/api/";
      next();
    },
    routes,
  );
  app.use(routes);
  routes.use("/api", (req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });
  routes.get("/api/health", async (req, res) => {
    await db.get("SELECT 1 AS ready");
    res.json({
      data: {
        status: "ok",
        version: "0.2.0",
        demo,
        database: "mysql",
        registration: {
          domains: registration.domains,
          mail: registration.mail,
          mode: registration.mode,
        },
      },
    });
  });
  // 首页地图用：底图配置和启用中的回收点，不需要登录。
  routes.get("/api/map", async (req, res) => {
    res.json({ data: await service.publicMap() });
  });
  routes.use("/api", async (req, res, next) => {
    req.user = await authenticate(db, token(req), clock().toISOString());
    // 页面定时轮询的接口（同步、行程位置）不写访问日志，否则日志很快被填满。
    const polled =
      (req.method === "GET" &&
        /^\/(updates|donations\/\d+\/track)$/.test(req.path)) ||
      (req.method === "POST" && req.path === "/position");
    if (req.user && !polled)
      res.once("finish", () => {
        const record = {
          time: clock().toISOString(),
          userId: req.user.id,
          operation: req.method + " " + req.path,
          result: res.statusCode,
          requestId: res.get("X-Request-ID"),
        };
        mkdir("./data/logs", { recursive: true })
          .then(() =>
            appendFile(
              "./data/logs/access.jsonl",
              JSON.stringify(record) + "\n",
            ),
          )
          .catch(() => {});
      });
    next();
  });
  routes.post(
    "/api/files",
    express.raw({ type: () => true, limit: "10mb" }),
    async (req, res) => {
      requireRole(
        req.user,
        "member",
        "collector",
        "institution",
        "school",
        "admin",
      );
      let name = "附件";
      try {
        name = decodeURIComponent(req.headers["x-file-name"] || "附件");
      } catch {}
      const data = await files.save(
        req.user,
        req.body,
        req.headers["content-type"]?.split(";")[0],
        name,
      );
      await db.run(
        "INSERT INTO events(actor_id,entity,entity_id,action,detail,created_at) VALUES(?,?,?,?,?,?)",
        [
          req.user.id,
          "file",
          0,
          "uploaded",
          `${data.mime} / ${data.size} 字节`,
          clock().toISOString(),
        ],
      );
      res.status(201).json({ data });
    },
  );
  routes.get("/api/files/:id", async (req, res) => {
    requireRole(
      req.user,
      "member",
      "collector",
      "institution",
      "school",
      "admin",
    );
    const file = await files.access(req.user, req.params.id);
    res.type(file.mime);
    if (file.mime === "application/pdf")
      res.set(
        "Content-Disposition",
        `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`,
      );
    res.send(file.bytes);
  });
  // 登录前的接口只收小请求体；带照片的大请求体要先通过登录检查。
  const smallJson = express.json({
    limit: "256kb",
    verify: (req, res, buffer) => (req.rawBody = buffer),
  });
  routes.post("/api/login", smallJson, async (req, res) => {
    const credentials = input(req);
    throttle(req, "login", 40);
    try {
      const result = await login(db, credentials, clock().toISOString());
      forgive(req, "login");
      res.set("Set-Cookie", cookie(req, result.token));
      res.json({ data: result.user });
    } catch (error) {
      await db.run(
        "INSERT INTO events(entity,entity_id,action,detail,outcome,created_at) VALUES(?,?,?,?,?,?)",
        [
          "user",
          0,
          "login_failed",
          String(credentials.username || "").slice(0, 30),
          "failure",
          clock().toISOString(),
        ],
      );
      throw error;
    }
  });
  // 注册第一步：向校园邮箱发送验证码。
  routes.post("/api/register/code", smallJson, async (req, res) => {
    const request = input(req);
    throttle(req, "register-code", 30);
    res.json({ data: await registration.requestCode(request) });
  });
  // 注册：邮箱域名、学号/工号都要通过检查。有发信时再核对邮箱验证码并立即开通；
  // 没有发信时账号先处于“待核验”，学校通过后才能登录。
  routes.post("/api/register", smallJson, async (req, res) => {
    const profile = input(req);
    throttle(req, "register", 30);
    const identity = await registration.identity(profile),
      verified = registration.mode === "code",
      time = clock().toISOString();
    if (verified) await registration.verify(profile);
    const user = await db.tx(async () => {
      const created = await register(db, profile, time, { approved: verified });
      for (const [issuer, subject] of [
        [EMAIL_ISSUER, identity.email],
        [ID_ISSUER, identity.studentId],
      ])
        await db.run(
          "INSERT INTO external_identities(issuer,subject,user_id) VALUES(?,?,?)",
          [issuer, subject, created.id],
        );
      await db.run(
        "INSERT INTO events(actor_id,entity,entity_id,action,detail,created_at) VALUES(?,?,?,?,?,?)",
        [
          created.id,
          "user",
          created.id,
          verified ? "registered" : "registration_requested",
          verified
            ? "成员凭校园邮箱验证码注册，不允许指定管理身份"
            : "提交注册申请，等待学校核验身份",
          time,
        ],
      );
      return created;
    });
    if (verified) registration.consume(identity.email);
    res.status(201).json({ data: { ...user, pending: !verified } });
  });
  routes.post("/api/integrations/:kind", smallJson, async (req, res) => {
    if (!integrationKey)
      throw new AppError("尚未配置外部接口密钥，接口默认关闭", 503);
    input(req);
    const time = String(req.headers["x-jxy-time"] || ""),
      nonce = String(req.headers["x-jxy-nonce"] || ""),
      signature = String(req.headers["x-jxy-signature"] || "");
    if (
      !/^[A-Za-z0-9_-]{8,80}$/.test(nonce) ||
      Math.abs(clock().getTime() - Number(time)) > 300000 ||
      !/^\d{13}$/.test(time) ||
      !/^[a-f0-9]{64}$/.test(signature)
    )
      throw new AppError("外部请求签名无效", 403);
    const expected = createHmac("sha256", integrationKey)
      .update(time + "." + nonce + ".")
      .update(req.rawBody || Buffer.alloc(0))
      .digest();
    if (!timingSafeEqual(Buffer.from(signature, "hex"), expected))
      throw new AppError("外部请求签名无效", 403);
    const result = await db.tx(async () => {
      if (
        await db.get("SELECT nonce FROM integration_nonces WHERE nonce=?", [
          nonce,
        ])
      )
        throw new AppError("外部请求已处理，不允许重放", 409);
      await db.run(
        "INSERT INTO integration_nonces(nonce,created_at) VALUES(?,?)",
        [nonce, clock().toISOString()],
      );
      if (req.params.kind === "identity") {
        const user = await db.get(
          "SELECT u.* FROM external_identities e JOIN users u ON u.id=e.user_id WHERE e.issuer=? AND e.subject=? AND u.enabled=1",
          [
            text(req.body.issuer, "签发方", 80),
            text(req.body.subject, "外部身份", 160),
          ],
        );
        if (!user) throw new AppError("此外部身份尚未映射到有效本地账号", 403);
        return issueSession(db, user, clock().toISOString());
      }
      if (req.params.kind === "weighing") {
        const donation = await db.get("SELECT id FROM donations WHERE id=?", [
          Number(req.body.donationId),
        ]);
        if (!donation) throw new AppError("旧物记录不存在", 404);
        const { id } = await db.run(
          "INSERT INTO device_readings(donation_id,device_id,weight,created_at) VALUES(?,?,?,?)",
          [
            donation.id,
            text(req.body.deviceId, "设备标识", 80),
            decimal(req.body.weight, "称重读数"),
            clock().toISOString(),
          ],
        );
        return { readingId: id, requiresHumanConfirmation: true };
      }
      if (req.params.kind === "partner-event") {
        const batch = await db.get(
          "SELECT id,institution_id FROM batches WHERE id=?",
          [Number(req.body.batchId)],
        );
        if (!batch || batch.institution_id !== Number(req.body.institutionId))
          throw new AppError("机构与批次不匹配", 403);
        const result = await db.run(
          "INSERT INTO events(actor_id,entity,entity_id,action,detail,created_at) VALUES(?,?,?,?,?,?)",
          [
            batch.institution_id,
            "batch",
            batch.id,
            "external_notice",
            text(req.body.message, "机构外部回执", 1000),
            clock().toISOString(),
          ],
        );
        return { noticeId: result.id, requiresHumanConfirmation: true };
      }
      throw new AppError(
        "仅开放受签名验证的身份、称重及机构回执扩展，禁止执行上传脚本",
        404,
      );
    });
    if (result.token) {
      res.set("Set-Cookie", cookie(req, result.token));
      res.json({ data: result.user });
    } else res.json({ data: result });
  });
  routes.use("/api", (req, res, next) => {
    requireRole(
      req.user,
      "member",
      "collector",
      "institution",
      "school",
      "admin",
    );
    next();
  });
  routes.use("/api", express.json({ limit: "72mb" }));
  routes.post("/api/logout", async (req, res) => {
    await db.run("DELETE FROM sessions WHERE token=?", [
      tokenHash(token(req) || ""),
    ]);
    await db.run(
      "INSERT INTO events(actor_id,entity,entity_id,action,detail,created_at) VALUES(?,?,?,?,?,?)",
      [
        req.user.id,
        "user",
        req.user.id,
        "logout",
        "退出登录",
        clock().toISOString(),
      ],
    );
    res.set("Set-Cookie", cookie(req, ""));
    res.json({ data: { message: "已退出" } });
  });
  const get = (path, name, ...args) =>
    routes.get("/api" + path, async (req, res) =>
      res.json({
        data: await service[name](req.user, ...args.map((fn) => fn(req))),
      }),
    );
  const write = (method, path, name, args, status = 200) =>
    routes[method]("/api" + path, async (req, res) => {
      if (!req.body || Array.isArray(req.body) || typeof req.body !== "object")
        throw new AppError("JSON 请求体格式不正确");
      const data = await service.write(
        req.user,
        name,
        args.map((fn) => fn(req)),
        {
          key: req.headers["idempotency-key"] || req.body.requestKey,
          route: req.method + " " + req.path,
          input: req.body,
        },
      );
      res.status(status).json({ data });
    });
  const body = (req) => req.body,
    id = (req) => req.params.id,
    query = (req) => req.query,
    action = (req) => req.params.action;
  get("/bootstrap", "bootstrap");
  get("/updates", "updates");
  get("/donations", "donations", query);
  get("/donations/:id", "donationDetails", id);
  get("/donations/:id/timeline", "timeline", id);
  get("/donations/:id/track", "track", id);
  // 地址搜索（?q=）与按坐标查地名（?lat=&lng=），由服务器代为请求地理编码服务。
  routes.get("/api/places", async (req, res) =>
    res.json({ data: await places.find(req.user, req.query) }),
  );
  write("post", "/position", "reportPosition", [body]);
  get("/notifications", "inbox");
  write("post", "/notifications/:id/read", "readNotification", [id]);
  write("post", "/donations", "createDonation", [body], 201);
  write("post", "/donations/:id/delete", "deleteDraft", [id]);
  write("post", "/donations/:id/:action", "donationAction", [id, action, body]);
  get("/locations", "pointsLocations");
  write("post", "/locations", "saveLocation", [() => null, body], 201);
  write("put", "/locations/:id", "saveLocation", [id, body]);
  get("/handover-issues", "handoverIssues");
  write("post", "/handover-issues/:id/resolve", "resolveIssue", [id, body]);
  get("/batches", "batches");
  write("post", "/batches", "createBatch", [body], 201);
  write("post", "/batches/:id/:action", "batchAction", [id, action, body]);
  get("/batches/:id/results", "resultHistory", id);
  write("post", "/process-results/:id/review", "reviewResult", [id, body]);
  get("/listings", "listings");
  write("post", "/listings", "createListing", [body], 201);
  write("put", "/listings/:id", "editListing", [id, body]);
  write("post", "/listings/:id/review", "reviewListing", [id, body]);
  write("post", "/listings/:id/withdraw", "withdrawListing", [id, body]);
  get("/reservations", "reservations", query);
  write("post", "/reservations", "reserve", [body], 201);
  write("post", "/reservations/redeem", "redeem", [body]);
  write("post", "/reservations/:id/cancel", "cancelReservation", [id]);
  get("/ledger", "ledger");
  get("/certificate", "certificate");
  get("/activity-records", "activities");
  write("post", "/activity-records", "recordActivity", [body], 201);
  write("post", "/activity-records/:id/void", "voidActivity", [id, body]);
  get("/complaints", "complaints");
  write("post", "/complaints", "createComplaint", [body], 201);
  write("post", "/complaints/:id/:action", "complaintAction", [
    id,
    action,
    body,
  ]);
  routes.get("/api/settings", async (req, res) =>
    res.json({
      data: {
        ...(await service.settings()),
        rules: await db.all(
          "SELECT * FROM point_rules WHERE version=(SELECT MAX(version) FROM point_rules)",
        ),
      },
    }),
  );
  write("put", "/settings", "updateSettings", [body]);
  get("/point-rule-history", "ruleHistory");
  get("/users", "users");
  write("post", "/users", "createUser", [body], 201);
  write("patch", "/users/:id", "updateUser", [id, body]);
  get("/registrations", "registrations");
  write("post", "/registrations/:id/review", "reviewRegistration", [id, body]);
  get("/institutions", "institutions");
  write("put", "/institutions/:id", "saveInstitution", [id, body]);
  write("put", "/profile", "updateProfile", [body]);
  get("/stats", "stats", query);
  get("/audit", "audit");
  write("post", "/identity-mappings", "mapIdentity", [body]);
  routes.get("/api/storage", async (req, res) => {
    requireRole(req.user, "admin");
    await mkdir(files.root, { recursive: true });
    const stat = await statfs(files.root);
    res.json({
      data: {
        availableBytes: Number(stat.bavail) * Number(stat.bsize),
        minimumBytes: 10 * 1024 ** 3,
      },
    });
  });
  routes.post("/api/password", async (req, res) => {
    const passwords = input(req);
    throttle(req, "password", 10);
    if (!(await verifyPassword(req.user, passwords.oldPassword)))
      throw new AppError("当前密码不正确");
    const data = await service.changePassword(req.user, passwords);
    res.set("Set-Cookie", cookie(req, ""));
    res.json({ data });
  });
  routes.use("/api", (req, res, next) => next(new AppError("接口不存在", 404)));
  app.use(express.static(publicRoot, { etag: true, maxAge: 0 }));
  app.use((req, res, next) => next(new AppError("页面不存在", 404)));
  app.use(async (error, req, res, next) => {
    const status =
      error instanceof AppError
        ? error.status
        : error.type === "entity.too.large"
          ? 413
          : error.type === "entity.parse.failed"
            ? 400
            : error.code === "ER_DUP_ENTRY"
              ? 409
              : 500;
    const message =
      error instanceof AppError
        ? error.message
        : status === 413
          ? "单附件不超过 10MB，业务附件最多 5 个"
          : status === 400
            ? "JSON 请求格式不正确"
            : status === 409
              ? "记录重复或业务状态冲突"
              : "服务暂时不可用，请稍后再试";
    if (status >= 500) {
      await mkdir("./data/logs", { recursive: true });
      await appendFile(
        "./data/logs/errors.jsonl",
        JSON.stringify({
          time: clock().toISOString(),
          userId: req.user?.id,
          operation: req.method + " " + req.path,
          code: error.code || error.name,
          requestId: res.get("X-Request-ID"),
        }) + "\n",
      ).catch(() => {});
      console.error(
        JSON.stringify({
          time: clock().toISOString(),
          operation: req.method + " " + req.path,
          code: error.code || error.name,
        }),
      );
    }
    if (!res.headersSent)
      res
        .status(status)
        .json({ error: { message, code: error.code || "INVALID_REQUEST" } });
    else res.end();
  });
  const interval = setInterval(
    () =>
      service
        .expire()
        .catch((error) => console.error("[expiry]", error.code || error.name)),
    1000,
  );
  interval.unref();
  // 每小时清一次过期会话、旧的幂等记录和外部请求随机数。
  const tidy = () =>
    service
      .cleanup()
      .catch((error) => console.error("[cleanup]", error.code || error.name));
  const housekeeping = setInterval(tidy, 3600000);
  housekeeping.unref();
  await tidy();
  const server = createServer(app);
  server.on("close", () => {
    clearInterval(interval);
    clearInterval(housekeeping);
  });
  return {
    server,
    app,
    db,
    files,
    service,
    close: async () => {
      clearInterval(interval);
      clearInterval(housekeeping);
      if (server.listening)
        await new Promise((resolve, reject) =>
          server.close((error) => (error ? reject(error) : resolve())),
        );
      await db.close();
    },
  };
}
