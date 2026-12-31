import { AppError, requireRole } from "./auth.mjs";
import { createPointsAccount } from "./points.mjs";
export const CATEGORIES = [
  "书籍教材",
  "学习用品",
  "生活用品",
  "衣物织品",
  "电子设备",
  "其他",
];
export const CAMPUSES = ["四平路校区", "嘉定校区", "沪西校区", "沪北校区"];
export const CLASSIFICATIONS = ["可再利用", "适合捐赠", "需要维修", "材料回收"];
export const ROUTES = ["公益", "维修", "材料回收"];
export const clean = (value) => String(value ?? "").trim();
export function text(value, label, max = 1000) {
  const s = clean(value);
  if (!s || s.length > max) throw new AppError(`${label}须为 1–${max} 字`);
  return s;
}
export function integer(value, label, min = 1, max = 10000) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max)
    throw new AppError(`${label}须为 ${min}–${max} 的整数`);
  return n;
}
export function choice(value, items, label) {
  if (!items.includes(value)) throw new AppError(`${label}无效`);
  return value;
}
export function decimal(value, label, min = 0.001, max = 5000) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < min || n > max)
    throw new AppError(`${label}须在 ${min}–${max} 之间`);
  return Math.round(n * 1000) / 1000;
}
// 坐标一律按 WGS-84 保存；两项都留空表示“未在地图上标记”。
export function coordinates(input, label = "地图位置") {
  const blank = (v) => v === undefined || v === null || v === "";
  if (blank(input?.lat) && blank(input?.lng)) return { lat: null, lng: null };
  const lat = Number(input.lat),
    lng = Number(input.lng);
  if (
    blank(input.lat) ||
    blank(input.lng) ||
    !Number.isFinite(lat) ||
    !Number.isFinite(lng) ||
    Math.abs(lat) > 85 ||
    Math.abs(lng) > 180
  )
    throw new AppError(`${label}无效，请在地图上重新标记`);
  return { lat: Math.round(lat * 1e6) / 1e6, lng: Math.round(lng * 1e6) / 1e6 };
}
// 各校区地图的默认中心（WGS-84）和缩放级别。
export const CAMPUS_CENTERS = {
  四平路校区: [31.2835, 121.4978, 16],
  嘉定校区: [31.2865, 121.2093, 15],
  沪西校区: [31.2736, 121.3858, 16],
  沪北校区: [31.2637, 121.4546, 16],
};
const DEFAULT_TILES = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
// 底图配置。MAP_TILE_URL 留空用 OpenStreetMap；设为 none 则不加载底图。
export function mapSettings(env = process.env) {
  const raw = clean(env.MAP_TILE_URL ?? DEFAULT_TILES),
    tiles = /^(none|off|0)$/i.test(raw) ? "" : raw || DEFAULT_TILES,
    subdomains = clean(env.MAP_TILE_SUBDOMAINS || "abc"),
    coords = clean(env.MAP_TILE_COORDS || "wgs84").toLowerCase(),
    origins = new Set();
  if (!["wgs84", "gcj02"].includes(coords))
    throw new Error("MAP_TILE_COORDS 只能是 wgs84 或 gcj02");
  if (!/^[a-z0-9]{1,8}$/i.test(subdomains))
    throw new Error("MAP_TILE_SUBDOMAINS 只能是 1–8 个字母或数字");
  if (tiles) {
    if (!["{z}", "{x}", "{y}"].every((part) => tiles.includes(part)))
      throw new Error("MAP_TILE_URL 需要包含 {z}、{x}、{y}");
    for (const s of tiles.includes("{s}") ? subdomains : "a") {
      let address;
      try {
        address = new URL(tiles.replaceAll("{s}", s).replace(/[{}]/g, ""));
      } catch {
        throw new Error("MAP_TILE_URL 不是有效的网址");
      }
      if (!["https:", "http:"].includes(address.protocol))
        throw new Error("MAP_TILE_URL 必须以 http(s):// 开头");
      origins.add(address.origin);
    }
  }
  const own = tiles === DEFAULT_TILES;
  return {
    tiles,
    subdomains,
    coords,
    attribution: clean(
      env.MAP_TILE_ATTRIBUTION ?? (own ? "© OpenStreetMap 贡献者" : ""),
    ).slice(0, 80),
    attributionUrl: own ? "https://www.openstreetmap.org/copyright" : "",
    campuses: CAMPUS_CENTERS,
    origins: [...origins],
  };
}
export const parse = (value) =>
  typeof value === "string" ? JSON.parse(value) : value;
export function unpack(row) {
  if (!row) return row;
  const result = { ...row };
  for (const key of [
    "photos",
    "handover_photos",
    "proofs",
    "evidence",
    "categories",
    "staff_ids",
    "proposal",
    "rule_snapshot",
  ])
    if (key in result)
      result[key] = result[key]
        ? parse(result[key])
        : key === "rule_snapshot"
          ? null
          : [];
  return result;
}
export function context(
  db,
  files,
  { clock = () => new Date(), demo = true } = {},
) {
  const now = () => clock().toISOString();
  const row = async (table, id, lock = false) => {
    if (
      ![
        "users",
        "donations",
        "collection_points",
        "appointment_changes",
        "handover_issues",
        "batches",
        "process_results",
        "listings",
        "reservations",
        "complaints",
        "activity_records",
      ].includes(table)
    )
      throw new Error("Unknown entity");
    const value = await db.get(
      `SELECT * FROM ${table} WHERE id=?${lock ? " FOR UPDATE" : ""}`,
      [integer(id, "编号", 1, Number.MAX_SAFE_INTEGER)],
    );
    if (!value) throw new AppError("记录不存在", 404);
    return value;
  };
  const event = (user, entity, id, action, detail = "", outcome = "success") =>
    db.run(
      "INSERT INTO events(actor_id,entity,entity_id,action,detail,outcome,created_at) VALUES(?,?,?,?,?,?,?)",
      [user?.id ?? null, entity, id, action, detail, outcome, now()],
    );
  const pointsAccount = createPointsAccount(db, now);
  const config = async () => ({
    reservationHours: 48,
    complaintDays: 3,
    ...Object.fromEntries(
      (await db.all("SELECT * FROM settings")).map((r) => [
        r.setting_key,
        parse(r.value),
      ]),
    ),
  });
  const rules = async () =>
    db.all(
      "SELECT * FROM point_rules WHERE version=(SELECT MAX(version) FROM point_rules) ORDER BY id",
    );
  const own = (user, d) => {
    if (d.user_id !== user.id) throw new AppError("只能操作本人的记录", 403);
  };
  const activeInstitution = async (user) => {
    requireRole(user, "institution");
    const profile = unpack(
      await db.get("SELECT * FROM institution_profiles WHERE user_id=?", [
        user.id,
      ]),
    );
    if (!user.approved || !profile?.active)
      throw new AppError("本机构尚未审核或合作已暂停，只能查阅历史记录", 403);
    return profile;
  };
  const timestamp = (value, label = "时间") => {
    // JS 会把 2 月 30 日悄悄算成 3 月 2 日：字符串先按年月日逐项核对，不存在的日期直接拒绝。
    if (typeof value === "string") {
      const parts =
        /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?)?\s*(?:Z|[+-]\d{2}:?\d{2})?$/i.exec(
          value.trim(),
        );
      if (!parts) throw new AppError(`${label}格式无效`);
      const [year, month, day, hour = 0, minute = 0, second = 0] = parts
          .slice(1, 7)
          .map((part) => (part === undefined ? undefined : Number(part))),
        probe = new Date(Date.UTC(year, month - 1, day));
      if (
        probe.getUTCFullYear() !== year ||
        probe.getUTCMonth() !== month - 1 ||
        probe.getUTCDate() !== day ||
        hour > 23 ||
        minute > 59 ||
        second > 59
      )
        throw new AppError(`${label}不是有效的日期`);
    }
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) throw new AppError(`${label}格式无效`);
    return d.toISOString();
  };
  const future = (value) => {
    const valueISO = timestamp(value, "预约时间");
    if (valueISO <= now()) throw new AppError("预约时间必须晚于当前时间");
    return valueISO;
  };
  const canDonation = async (user, d) => {
    requireRole(user, "member", "collector", "institution", "school");
    if (user.role === "member") own(user, d);
    // 草稿只属于提交者本人。
    else if (d.status === "draft")
      throw new AppError("记录不存在或无权查看", 404);
    if (user.role === "collector" && d.collector_id !== user.id) {
      const p = d.point_id
        ? unpack(await row("collection_points", d.point_id))
        : null;
      if (d.method !== "定点回收" || !p?.staff_ids.includes(user.id))
        throw new AppError("只能查看分配给自己或所属点位的记录", 403);
    }
    if (
      user.role === "institution" &&
      !(await db.get(
        "SELECT bi.id FROM batch_items bi JOIN batches b ON b.id=bi.batch_id WHERE bi.donation_id=? AND b.institution_id=?",
        [d.id, user.id],
      ))
    )
      throw new AppError("无权查看此旧物记录", 403);
  };
  const validateAppointment = async (d, input) => {
    const method = choice(
        input.method || d.method,
        ["上门回收", "定点回收"],
        "回收方式",
      ),
      appointment = future(input.appointment),
      campus = choice(input.campus || d.campus, CAMPUSES, "校区");
    let point = null,
      location = clean(input.location),
      spot = { lat: null, lng: null };
    if (method === "定点回收") {
      point = unpack(
        await row("collection_points", input.pointId || input.point_id),
      );
      if (!point.enabled || !point.categories.includes(d.category))
        throw new AppError("该点位已停用或不接收此类物品");
      if (point.campus !== campus) throw new AppError("校区与投放点不一致");
      const at = new Date(Date.parse(appointment) + 8 * 3600000)
        .toISOString()
        .slice(11, 16);
      if (at < point.open_time || at > point.close_time)
        throw new AppError(
          `请在投放点开放时间 ${point.open_time}–${point.close_time} 内预约`,
        );
      location = point.location;
      spot = { lat: point.lat ?? null, lng: point.lng ?? null };
    } else {
      location = text(location, "上门地点", 200);
      spot = coordinates(input, "上门位置");
    }
    return {
      method,
      appointment,
      campus,
      location,
      pointId: point?.id ?? null,
      lat: spot.lat,
      lng: spot.lng,
      contact: text(input.contact || d.contact, "联系方式", 100),
    };
  };
  return {
    db,
    files,
    clock,
    demo,
    now,
    row,
    event,
    pointsAccount,
    config,
    rules,
    own,
    activeInstitution,
    timestamp,
    future,
    canDonation,
    validateAppointment,
  };
}
