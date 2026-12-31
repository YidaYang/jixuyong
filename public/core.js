export { icon } from "./icons.js";
import { mountMaps } from "./map.js";
import { icon } from "./icons.js";
export const $ = (s, root = document) => root.querySelector(s);
export const escape = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
export const roles = {
  member: "学生 / 教职工",
  collector: "回收工作人员",
  institution: "合作机构",
  school: "学校管理者",
  admin: "系统管理员",
};
export const statuses = {
  draft: "草稿",
  submitted: "待预约",
  pending: "待学校派单",
  assigned: "已分配待接单",
  assignment_rejected: "拒单待重派",
  accepted: "已接单",
  pending_fixed: "待到点交接",
  awaiting_confirmation: "待用户确认",
  collected: "已交接待分类",
  classified: "已分类",
  published: "待机构认领",
  claimed: "已认领",
  receipt_issue: "接收差异待核实",
  received: "机构已接收",
  processed: "处理完成",
  cancelled: "已取消",
  terminated: "已终止",
  voided: "已撤销",
  rejected: "已退回",
  approved: "已审核",
  withdrawn: "已撤回",
  reserved: "待领取",
  redeemed: "已领取",
  expired: "已超时",
  sold_out: "已领完",
  open: "待处理",
  resolved: "已处理",
  appealed: "复核中",
  closed: "已结案",
  confirmed: "已核实",
};
// The same status word means different things on different records.
const statusByKind = {
  listing: {
    pending: "待学校审核",
    approved: "已上架",
    ended: "已过领取期",
    withdrawn: "已下架",
  },
  result: { pending: "待学校审核", approved: "审核通过" },
  batch: { draft: "待发布", claimed: "已认领待接收" },
  complaint: {
    open: "待学校处理",
    awaiting_confirmation: "待投诉人确认",
  },
  issue: { open: "待学校核实" },
  activity: { voided: "已撤销" },
};
export const statusLabel = (status, kind = "") =>
  statusByKind[kind]?.[status] || statuses[status] || status || "—";
const tones = {
  good: [
    "approved",
    "collected",
    "classified",
    "processed",
    "redeemed",
    "closed",
    "confirmed",
    "received",
    "resolved",
  ],
  bad: [
    "receipt_issue",
    "assignment_rejected",
    "rejected",
    "voided",
    "appealed",
    "terminated",
    "expired",
  ],
  quiet: ["draft", "cancelled", "withdrawn", "sold_out"],
};
export const tone = (status) =>
  tones.good.includes(status)
    ? "green"
    : tones.bad.includes(status)
      ? "red"
      : tones.quiet.includes(status)
        ? "gray"
        : "amber";
export const actions = {
  external_notice: "机构外部回执（待核实）",
  submitted: "提交信息",
  booked: "回收预约",
  draft_saved: "保存草稿",
  assigned: "学校派单",
  reassigned: "改派分类人员",
  draft_deleted: "删除草稿",
  departed: "回收员出发",
  arrived: "回收员到达",
  assignment_rejected: "拒单",
  claimed: "接单 / 认领",
  handover: "登记交接",
  confirmed: "双方确认",
  disputed: "交接异议",
  classified: "分类并计分",
  change_requested: "提出改约",
  change_accepted: "同意改约",
  change_rejected: "拒绝改约",
  rescheduled: "修改预约",
  cancelled: "取消",
  issue: "登记异常",
  issue_resolved: "处理交接异常",
  created: "建立批次",
  corrected: "纠正批次",
  published: "发布批次",
  withdrawn: "撤回",
  released: "重新开放认领",
  received: "确认接收",
  process_submitted: "提交结果审核",
  result_approved: "结果通过审核",
  result_rejected: "结果退回修改",
  receipt_issue: "登记接收差异",
  receipt_resolved: "学校核实差异",
  voided: "核实撤销",
  photos_updated: "调整附件",
  responded: "答复待确认",
  closed: "用户确认结案",
  login: "登录",
  logout: "退出登录",
  login_failed: "登录失败",
  registered: "注册账号",
  registration_requested: "提交注册申请",
  registration_approved: "注册核验通过",
  registration_rejected: "注册核验未通过",
  uploaded: "上传附件",
  updated: "更新资料",
  profile_updated: "修改个人资料",
  password_changed: "修改密码",
  reserved: "预约领取",
  redeemed: "核销领取",
  expired: "预约超时",
  approved: "审核通过",
  rejected: "审核退回",
  resubmitted: "修改重交",
  supplemented: "追加材料",
  authorized: "授权人员",
  appealed: "申请复核",
  points_corrected: "积分更正",
  identity_mapped: "身份映射",
};
export const state = {
  boot: null,
  view: "overview",
  authMode: "login",
  filter: "全部",
  query: "",
  campus: "全部校区",
  donations: [],
  batches: [],
  listings: [],
  reservations: [],
  complaints: [],
  users: [],
  registrations: [],
  institutions: [],
  locations: [],
  issues: [],
  activities: [],
  audit: [],
  ledger: { entries: [] },
  stats: null,
  formHandler: null,
  dialogRefresh: null,
  requestId: null,
};
const windowKey = "jxy.window";
const newWindowId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
let windowId = newWindowId();
function claimWindow(id) {
  return new Promise((resolve, reject) => {
    navigator.locks
      .request(windowKey + ":" + id, { ifAvailable: true }, (lock) => {
        if (!lock) return resolve(false);
        return new Promise((release) => {
          window.addEventListener("pagehide", release, { once: true });
          resolve(true);
        });
      })
      .catch(reject);
  });
}
export async function restoreWindowSession() {
  const saved = sessionStorage.getItem(windowKey);
  if (navigator.locks) {
    // A duplicate inherits sessionStorage. Only the live owner can use that slot.
    let candidate = saved || windowId;
    while (!(await claimWindow(candidate))) candidate = newWindowId();
    windowId = candidate;
  } else if (
    saved &&
    performance.getEntriesByType("navigation")[0]?.type === "reload"
  ) {
    windowId = saved;
  }
  sessionStorage.setItem(windowKey, windowId);
}
export const windowUrl = (path) =>
  path.startsWith("/api/") ? `/w/${windowId}${path}` : path;
export async function api(path, method = "GET", body) {
  let response, result;
  try {
    response = await fetch(windowUrl("/api" + path), {
      method,
      credentials: "same-origin",
      headers: body
        ? {
            "Content-Type": "application/json",
            ...(body.requestKey ? { "Idempotency-Key": body.requestKey } : {}),
          }
        : {},
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    // 浏览器只会给出 “Failed to fetch”：换成能照着做的中文提示。
    throw new Error(
      navigator.onLine === false
        ? "网络已断开，这次没有提交成功。已填的内容还在，恢复联网后再点一次即可"
        : "连接不上服务器，这次没有提交成功。已填的内容还在，请检查网络后再点一次",
    );
  }
  try {
    result = await response.json();
  } catch {
    throw new Error("服务器暂时没有正常响应，请稍后再试");
  }
  if (!response.ok) {
    if (response.status === 401 && result.error?.code === "UNAUTHENTICATED") {
      const wasSignedIn = !!state.boot;
      state.boot = null;
      state.render?.();
      if (wasSignedIn) toast("登录已失效，请重新登录", true);
    }
    throw new Error(result.error?.message || "请求失败");
  }
  return result.data;
}
export function toast(message, bad = false) {
  const el = $("#toast");
  el.textContent = message;
  el.className = `visible ${bad ? "bad" : ""}`;
  // Re-open as a popover so the message sits above an open dialog.
  try {
    if (el.matches(":popover-open")) el.hidePopover();
    el.showPopover?.();
  } catch {}
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => {
    el.className = "";
    try {
      el.hidePopover?.();
    } catch {}
  }, 4200);
}
const two = (n) => String(n).padStart(2, "0");
const clock = (d) => `${two(d.getHours())}:${two(d.getMinutes())}`;
const monthDay = (d) => `${d.getMonth() + 1}月${d.getDate()}日`;
export const date = (value) => {
  if (!value) return "—";
  const d = new Date(value);
  return `${monthDay(d)} ${clock(d)}`;
};
const campusTime = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  month: "long",
  day: "numeric",
  weekday: "short",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
export const when = (value) => {
  if (!value) return "时间待定";
  return campusTime.format(new Date(value)).replace("日周", "日 周");
};

// 只转换预约记录中的时间，保留改约前的历史值和原始地点。
export function timelineDetail({ action, detail }) {
  if (action !== "booked" || !detail) return detail;
  return detail.replace(
    /^(上门回收|定点回收) · (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z) · /,
    (original, method, iso) =>
      Number.isFinite(Date.parse(iso)) ? `${method} · ${when(iso)} · ` : original,
  );
}

// 表单只精确到分钟。接收当分钟选取该分钟内最早的合法时刻。
export function processTimeForMinute(value, receivedAt) {
  if (receivedAt && Date.parse(value) === Math.floor(Date.parse(receivedAt) / 60000) * 60000)
    return receivedAt;
  return value;
}
export const dayOnly = (value) => (value ? monthDay(new Date(value)) : "—");
export const num = (value) =>
  Number(value || 0).toLocaleString("zh-CN", { maximumFractionDigits: 3 });
export const badge = (status, kind = "") =>
  `<span class="badge ${tone(status)}">${escape(statusLabel(status, kind))}</span>`;
export const button = (label, action, id = "", cls = "secondary") =>
  `<button type="button" class="btn ${cls}" data-action="${action}" data-id="${escape(id)}">${label}</button>`;

/* ---------- pictures ---------- */
const categorySlugs = {
  书籍教材: "books",
  学习用品: "study",
  生活用品: "daily",
  衣物织品: "clothes",
  电子设备: "tech",
  其他: "other",
};
export const categoryImage = (category, seed = 0) =>
  `/images/cat-${categorySlugs[category] || "other"}-${(Math.abs(Number(seed) || 0) % 3) + 1}.webp`;
export const scene = (name) => `/images/scene-${name}.webp`;
export const attachmentUrl = (item) =>
  windowUrl(typeof item === "string" ? item : item.url);
const firstImage = (items) =>
  (items || [])
    .map(attachmentUrl)
    .find((url) => !url.endsWith("#pdf"));
// A record's own photo when it has one; otherwise a stock picture of its
// category, labelled so nobody mistakes it for the real item.
export function picture(row, { category = row.category, seed = row.id } = {}) {
  const own = firstImage(row.photos);
  const stock = categoryImage(category, seed);
  return own
    ? `<img class="cover" src="${escape(own)}" data-fallback="${stock}" alt="${escape(row.title || "物品照片")}" loading="lazy">`
    : `<img class="cover" src="${stock}" alt="" loading="lazy"><span class="stock-note">类别示意图</span>`;
}
export const photo = (row) => `<div class="thumb">${picture(row)}</div>`;
export const gallery = (items) =>
  items?.length
    ? `<div class="gallery">${items
        .map((item) => {
          const url = attachmentUrl(item);
          return url.endsWith("#pdf")
            ? `<a class="proof-file" href="${escape(url)}" target="_blank" rel="noopener">${icon("download")} 查看 PDF 证明</a>`
            : `<a href="${escape(url)}" target="_blank" rel="noopener"><img src="${escape(url)}" alt="物品照片或业务证明" loading="lazy"></a>`;
        })
        .join("")}</div>`
    : "";

/* ---------- page furniture ---------- */
export const empty = (
  heading,
  desc = "新的记录会显示在这里。",
  action = "",
  image = "",
) =>
  `<div class="empty"><div class="empty-art">${image ? `<img src="${image}" alt="" loading="lazy">` : icon("leaf")}</div><h3>${escape(heading)}</h3><p>${escape(desc)}</p>${action}</div>`;
export const pageHead = ({ heading, desc = "", action = "", image = "" }) =>
  `<header class="page-head ${image ? "has-image" : ""}"><div class="page-head-text"><h1>${heading}</h1>${desc ? `<p>${desc}</p>` : ""}${action ? `<div class="page-head-actions">${action}</div>` : ""}</div>${image ? `<div class="page-head-image"><img src="${image}" alt="" loading="lazy"></div>` : ""}</header>`;
// Kept for callers that still pass the old four arguments.
export const title = (overline, heading, desc = "", action = "") =>
  pageHead({ heading, desc, action });
export const options = (items, current) =>
  items
    .map((i) => {
      const [v, label] = Array.isArray(i) ? i : [i, i];
      return `<option value="${escape(v)}" ${String(v) === String(current) ? "selected" : ""}>${escape(label)}</option>`;
    })
    .join("");
export const field = (
  label,
  name,
  type = "text",
  value = "",
  attrs = "",
  required = true,
) =>
  `<label>${label}<input name="${name}" type="${type}" value="${escape(value)}" ${attrs} ${required ? "required" : ""}></label>`;
export const selectField = (label, name, items, current, required = true) =>
  `<label>${label}<select name="${name}" ${required ? "required" : ""}>${options(items, current)}</select></label>`;
export const textarea = (
  label,
  name,
  placeholder = "",
  value = "",
  required = true,
  max = 2000,
) =>
  `<label>${label}<textarea name="${name}" rows="3" maxlength="${max}" placeholder="${escape(placeholder)}" ${required ? "required" : ""}>${escape(value)}</textarea></label>`;
export const check = (label, name, checked = false) =>
  `<label class="check-label"><input name="${name}" type="checkbox" ${checked ? "checked" : ""}>${label}</label>`;
export const checkGroup = (label, name, items, selected = []) =>
  `<fieldset class="check-group"><legend>${label}</legend>${items
    .map((i) => {
      const [v, l] = Array.isArray(i) ? i : [i, i];
      return `<label class="check-label"><input type="checkbox" name="${name}" value="${escape(v)}" ${selected.map(String).includes(String(v)) ? "checked" : ""}>${escape(l)}</label>`;
    })
    .join("")}</fieldset>`;
export const upload = (label, name = "photos", required = true, pdf = false) =>
  `<label class="upload-label">${label}<span class="upload-box">${icon("camera")}<span>选择附件<small>最多 5 个 · 每个不超过 10MB · ${pdf ? "图片或 PDF 证明" : "PNG / JPEG / WebP"}</small></span><input type="file" name="${name}" accept="image/png,image/jpeg,image/webp${pdf ? ",application/pdf" : ""}" multiple ${required ? "required" : ""}></span></label><div class="photo-preview" data-preview="${name}"></div>`;
export function localDate(value) {
  const d = new Date(value);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);
}

/* ---------- dialog ---------- */
let lastFocus;
function openDialog(html, cls = "") {
  const d = $("#dialog");
  if (!d.open) lastFocus = document.activeElement;
  d.className = cls;
  d.innerHTML = html;
  if (!d.open) d.showModal();
  d.scrollTop = 0;
  mountMaps(d);
  return d;
}
export function showDialog(heading, body, handler = null, submit = "确认提交") {
  state.dialogRefresh = null;
  state.formHandler = handler;
  state.existingFiles = {};
  openDialog(
    `<div class="dialog-head"><h2 id="dialog-title">${heading}</h2><button class="icon-btn" data-action="close-dialog" type="button" aria-label="关闭对话框">${icon("close")}</button></div>${handler ? `<form id="dialog-form">${body}<div class="form-error" role="alert"></div><div class="dialog-actions">${button("取消", "close-dialog")}<button class="btn primary" type="submit">${submit}</button></div></form>` : `<div class="dialog-body">${body}</div>`}`,
  );
}
// A dialog that brings its own layout, such as sign-in.
export function showPanel(html, cls) {
  state.dialogRefresh = null;
  state.formHandler = null;
  state.existingFiles = {};
  openDialog(html, cls);
}
export function closeDialog() {
  state.formHandler = null;
  state.dialogRefresh = null;
  const d = $("#dialog");
  if (d.open) d.close();
  if (lastFocus?.isConnected) lastFocus.focus();
}
export async function mutation(
  path,
  input,
  message = "操作已保存",
  method = "POST",
) {
  await api(path, method, input);
  closeDialog();
  await state.refresh();
  state.render();
  toast(message);
}
export function confirmAction(heading, description, handler, label = "确认") {
  showDialog(
    heading,
    `<p class="dialog-intro">${escape(description)}</p>`,
    handler,
    label,
  );
}
