import { mkdir, writeFile, readFile, unlink } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { resolve, join } from "node:path";
import { AppError } from "./auth.mjs";

export const MAX_FILE_SIZE = 10 * 1024 * 1024;
export function detectMime(data) {
  if (data.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")))
    return "image/png";
  if (data[0] === 255 && data[1] === 216 && data[2] === 255)
    return "image/jpeg";
  if (
    data.toString("ascii", 0, 4) === "RIFF" &&
    data.toString("ascii", 8, 12) === "WEBP"
  )
    return "image/webp";
  if (data.toString("ascii", 0, 5) === "%PDF-") return "application/pdf";
  throw new AppError("仅支持完整的 PNG、JPEG、WebP 图片或 PDF 证明文件");
}
export function createFiles(
  db,
  { directory = "./data/uploads", clock = () => new Date() } = {},
) {
  const root = resolve(directory);
  async function save(user, data, declared, name = "附件") {
    if (!Buffer.isBuffer(data) || !data.length || data.length > MAX_FILE_SIZE)
      throw new AppError("单个附件须大于 0 且不超过 10MB", 413);
    const mime = detectMime(data);
    if (
      declared &&
      declared !== mime &&
      declared !== "application/octet-stream"
    )
      throw new AppError("附件内容与声明格式不一致");
    const id = randomUUID();
    await mkdir(root, { recursive: true });
    await writeFile(join(root, id), data, { flag: "wx" });
    await db.run(
      "INSERT INTO files(id,owner_id,mime,size,name,path,created_at) VALUES(?,?,?,?,?,?,?)",
      [
        id,
        user.id,
        mime,
        data.length,
        String(name).slice(0, 160),
        id,
        clock().toISOString(),
      ],
    );
    return {
      url: `/api/files/${id}${mime === "application/pdf" ? "#pdf" : ""}`,
      name: String(name).slice(0, 160),
      mime,
      size: data.length,
    };
  }
  async function validate(
    user,
    values = [],
    required = false,
    imageOnly = false,
  ) {
    if (
      !Array.isArray(values) ||
      values.length > 5 ||
      (required && !values.length)
    )
      throw new AppError("附件最多 5 个，必填处请至少上传 1 个");
    const urls = [];
    for (let value of values) {
      if (value && typeof value === "object") value = value.url;
      if (typeof value !== "string") throw new AppError("附件引用无效");
      if (value.startsWith("data:")) {
        const match = value.match(
          /^data:(image\/(?:png|jpeg|webp)|application\/pdf);base64,([A-Za-z0-9+/]+=*)$/,
        );
        if (!match) throw new AppError("附件格式无效");
        value = (await save(user, Buffer.from(match[2], "base64"), match[1]))
          .url;
      }
      const match = value.match(/^\/api\/files\/([a-f0-9-]{36})(?:#pdf)?$/);
      if (!match) throw new AppError("请上传附件后使用系统返回的引用");
      const file = await db.get("SELECT * FROM files WHERE id=?", [match[1]]);
      if (!file || (file.owner_id !== user.id && user.role !== "school"))
        throw new AppError("只能引用本人上传或学校有权维护的附件", 403);
      if (imageOnly && !file.mime.startsWith("image/"))
        throw new AppError("物品和交接照片不支持 PDF");
      urls.push(
        `/api/files/${file.id}${file.mime === "application/pdf" ? "#pdf" : ""}`,
      );
    }
    return urls;
  }
  async function access(user, id) {
    const file = await db.get("SELECT * FROM files WHERE id=?", [id]);
    if (!file) throw new AppError("附件不存在", 404);
    const ref = `%/api/files/${id}%`;
    let allowed = file.owner_id === user.id;
    // 学校和管理员可以查看业务附件，但别人还没提交的草稿照片除外。
    if (!allowed && ["school", "admin"].includes(user.role))
      allowed = !(await db.get(
        "SELECT id FROM donations WHERE status='draft' AND photos LIKE ?",
        [ref],
      ));
    if (!allowed)
      allowed = !!(await db.get(
        "SELECT id FROM listings WHERE photos LIKE ? AND status IN ('approved','sold_out')",
        [ref],
      ));
    if (!allowed)
      allowed = !!(await db.get(
        "SELECT id FROM donations WHERE (user_id=? OR collector_id=?) AND (photos LIKE ? OR handover_photos LIKE ?)",
        [user.id, user.id, ref, ref],
      ));
    // 定点回收在交接前没有 collector_id：点位工作人员按所属点位查看照片。
    if (!allowed && user.role === "collector")
      allowed = !!(await db.get(
        `SELECT d.id FROM donations d JOIN collection_points p ON p.id=d.point_id WHERE d.method='定点回收' AND d.status NOT IN ('draft','submitted') AND JSON_CONTAINS(p.staff_ids,CAST(? AS JSON)) AND (d.photos LIKE ? OR d.handover_photos LIKE ?)`,
        [JSON.stringify(user.id), ref, ref],
      ));
    if (!allowed)
      allowed = !!(await db.get(
        `SELECT pr.id FROM process_results pr JOIN batch_items bi ON bi.batch_id=pr.batch_id JOIN donations d ON d.id=bi.donation_id WHERE pr.proofs LIKE ? AND ((d.user_id=? AND pr.status='approved') OR pr.institution_id=?)`,
        [ref, user.id, user.id],
      ));
    if (!allowed)
      allowed = !!(await db.get(
        `SELECT c.id FROM complaints c LEFT JOIN complaint_messages m ON m.complaint_id=c.id LEFT JOIN complaint_participants p ON p.complaint_id=c.id WHERE (c.evidence LIKE ? OR m.photos LIKE ?) AND (c.user_id=? OR p.user_id=?)`,
        [ref, ref, user.id, user.id],
      ));
    if (!allowed)
      allowed = !!(await db.get(
        "SELECT id FROM activity_records WHERE user_id=? AND proofs LIKE ?",
        [user.id, ref],
      ));
    if (!allowed)
      allowed = !!(await db.get(
        "SELECT user_id FROM institution_profiles WHERE user_id=? AND proofs LIKE ?",
        [user.id, ref],
      ));
    if (!allowed)
      allowed = !!(await db.get(
        `SELECT d.id FROM donations d JOIN batch_items bi ON bi.donation_id=d.id JOIN batches b ON b.id=bi.batch_id WHERE b.institution_id=? AND (d.photos LIKE ? OR d.handover_photos LIKE ?)`,
        [user.id, ref, ref],
      ));
    if (!allowed) throw new AppError("没有查看此附件的权限", 403);
    return { ...file, bytes: await readFile(join(root, file.path)) };
  }
  // 所有会引用附件的列；删除附件前逐一确认没有别处还在用。
  const references = [
    ["donations", "photos"],
    ["donations", "handover_photos"],
    ["listings", "photos"],
    ["process_results", "proofs"],
    ["complaints", "evidence"],
    ["complaint_messages", "photos"],
    ["activity_records", "proofs"],
    ["institution_profiles", "proofs"],
  ];
  // 删除本人上传、且已经没有任何记录引用的附件。清理失败不影响业务结果。
  async function discard(user, urls = []) {
    for (const url of urls) {
      const id = /^\/api\/files\/([0-9a-f-]{36})/.exec(String(url?.url ?? url))?.[1];
      if (!id) continue;
      try {
        const file = await db.get(
          "SELECT id,path FROM files WHERE id=? AND owner_id=?",
          [id, user.id],
        );
        if (!file) continue;
        const ref = `%/api/files/${id}%`;
        let used = false;
        for (const [table, column] of references)
          if (
            await db.get(
              `SELECT 1 AS used FROM \`${table}\` WHERE \`${column}\` LIKE ? LIMIT 1`,
              [ref],
            )
          ) {
            used = true;
            break;
          }
        if (used) continue;
        await db.run("DELETE FROM files WHERE id=?", [id]);
        await unlink(join(root, file.path)).catch(() => {});
      } catch (error) {
        console.error("[files] discard", error.code || error.name);
      }
    }
  }
  return { save, validate, access, discard, root };
}
