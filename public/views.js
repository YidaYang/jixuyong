import {
  state,
  icon,
  escape,
  roles,
  actions,
  date,
  when,
  dayOnly,
  num,
  badge,
  statusLabel,
  button,
  empty,
  pageHead,
  options,
  picture,
  categoryImage,
  scene,
  gallery,
  field,
  selectField,
} from "./core.js";
import {
  mapSlot,
  hasSpot,
  distance,
  distanceText,
  walkText,
  navUrl,
  myPosition,
} from "./map.js";

const pad = (id) => String(id).padStart(4, "0");
const me = () => state.boot.user;
const brand = (href) =>
  `<a class="brand" href="${href}" aria-label="济续用 首页"><span class="brand-mark">${icon("leaf")}</span><span class="brand-name">济续用</span></a>`;
const more = (href, label) =>
  `<a class="more-link" href="${href}">${label}</a>`;
const sectionHead = (heading, desc = "", link = "") =>
  `<div class="section-head"><div><h2>${heading}</h2>${desc ? `<p>${desc}</p>` : ""}</div>${link}</div>`;

/* ================= navigation ================= */
export function navItems() {
  const r = me().role;
  if (r === "admin")
    return [
      ["overview", "home", "工作概览"],
      ["accounts", "users", "账号与权限"],
      ["registrations", "check", "注册核验"],
      ["audit", "shield", "操作日志"],
    ];
  const items = [["overview", "home", "校园概览"]];
  if (r !== "institution")
    items.push([
      "donations",
      "box",
      r === "member" ? "我的旧物" : "回收工作台",
    ]);
  if (["member", "collector", "school"].includes(r))
    items.push(["map", "map", "校园地图"]);
  if (["collector", "school"].includes(r))
    items.push(["issues", "alert", "交接异常"]);
  if (["collector", "institution", "school"].includes(r))
    items.push(["batches", "truck", "批次流转"]);
  items.push(["market", "bag", r === "school" ? "公益物品审核" : "公益好物"]);
  if (["member", "school"].includes(r))
    items.push([
      "reservations",
      "ticket",
      r === "member" ? "我的领取" : "领取核销",
    ]);
  if (r === "member") items.push(["points", "coin", "我的积分"]);
  if (["member", "school"].includes(r))
    items.push([
      "activities",
      "heart",
      r === "member" ? "活动参与" : "活动核实",
    ]);
  items.push([
    "complaints",
    "help",
    r === "school" ? "投诉与复核" : "投诉与协助",
  ]);
  if (r === "school") items.push(["registrations", "check", "注册核验"]);
  if (r === "school")
    items.push(
      ["locations", "pin", "回收点"],
      ["reports", "chart", "数据统计"],
      ["institutions", "building", "机构合作"],
      ["settings", "settings", "积分与规则"],
      ["audit", "shield", "操作日志"],
    );
  return items;
}

/* ================= signed-out landing ================= */
const categoryBlurbs = {
  书籍教材: "教材、考研资料、小说",
  学习用品: "台灯、文具、计算器",
  生活用品: "水壶、收纳、杯碗",
  衣物织品: "外套、牛仔裤、床品",
  电子设备: "耳机、键盘、显示器",
  其他: "运动器材、乐器、装饰",
};
const journeySteps = [
  [
    "提交并预约",
    "拍张照、写两句说明，选上门回收，或送到就近的固定投放点。",
    scene("planner"),
  ],
  [
    "当面交接",
    "回收员登记实际数量和重量，你核对无误后点确认。",
    scene("handover"),
  ],
  [
    "分类与流转",
    "分类后积分到账。学校合批，合作机构认领处理，结果经学校审核。",
    scene("sorting"),
  ],
  [
    "共享领取",
    "别人留下的好物上架后，用积分预约，到点带走。",
    scene("rack"),
  ],
];
const journey = (compact = false) =>
  `<ol class="journey ${compact ? "compact" : ""}">${journeySteps
    .map(
      ([heading, text, image], index) =>
        `<li><div class="journey-photo"><img src="${image}" alt="" loading="lazy"><span class="journey-number">${index + 1}</span></div><h3>${heading}</h3><p>${text}</p></li>`,
    )
    .join("")}</ol>`;
const demoRoles = [
  [
    "student",
    "学生 / 教职工",
    "提交旧物、预约回收、确认交接，用积分领取好物。",
    scene("lecture"),
  ],
  [
    "collector",
    "回收员",
    "接受派单、上门或在点位交接、登记并初步分类。",
    scene("bike"),
  ],
  [
    "partner",
    "合作机构",
    "认领批次、核对接收、登记处理结果、申请公益上架。",
    scene("hands"),
  ],
  [
    "school",
    "学校管理者",
    "派单、合批、审核结果与物品、核销领取、看统计。",
    scene("lawn"),
  ],
  [
    "admin",
    "系统管理员",
    "创建账号、调整角色与启停、查看操作日志。",
    scene("laptop"),
  ],
];
export function renderLanding() {
  const demo = state.demo;
  const sticker = (image, label, cls) =>
    `<figure class="sticker ${cls}"><img src="${image}" alt=""><figcaption class="hang-tag">${label}</figcaption></figure>`;
  return `<div class="landing">
<header class="site-header landing-header"><div class="wrap header-row">${brand("/")}<nav class="landing-nav" aria-label="页面导航">${button("好物类别", "scroll-to", "categories", "link")}${button("如何运作", "scroll-to", "how", "link")}${state.publicMap?.points?.some(hasSpot) ? button("回收点地图", "scroll-to", "map", "link") : ""}${button(demo ? "体验身份" : "参与角色", "scroll-to", "roles", "link")}</nav><div class="header-actions">${button("登录", "open-login", "", "ghost")}${button("注册", "open-register", "", "dark")}</div></div></header>
<main id="main" tabindex="-1">
<section class="hero wrap">
  <div class="hero-side left" aria-hidden="true">${sticker(categoryImage("书籍教材", 0), "读完的教材", "s1")}${sticker(categoryImage("学习用品", 1), "陪过你的台灯", "s2")}</div>
  <div class="hero-copy"><h1>把用不上的，<br>交给用得上的人。</h1><p>济续用是校园里的旧物公益回收与共享平台。预约回收、追踪去向，再用积分带走别人留下的好物。</p><div class="hero-actions">${button("注册校园账号", "open-register", "", "primary large")}${button("我已有账号", "open-login", "", "ghost large")}</div>${demo ? `<p class="hero-note">课堂演示环境，${button("选一个体验身份", "scroll-to", "roles", "link")}就能直接登录。</p>` : ""}</div>
  <div class="hero-side right" aria-hidden="true">${sticker(categoryImage("衣物织品", 0), "穿不上的外套", "s3")}${sticker(scene("handover"), "当面交给回收员", "s4")}</div>
</section>
<section class="band" id="categories"><div class="wrap">${sectionHead("好物有这六类", "每一件都由合作机构整理、学校审核后才上架。")}<div class="category-grid">${Object.entries(
    categoryBlurbs,
  )
    .map(
      ([name, blurb], index) =>
        `<button type="button" class="category-tile" data-action="open-login"><img src="${categoryImage(name, index === 4 ? 1 : 0)}" alt="" loading="lazy"><span class="category-name">${name}</span><span class="category-blurb">${blurb}</span></button>`,
    )
    .join(
      "",
    )}</div><p class="section-foot">登录后可以按校区筛选、查看库存并预约领取。</p></div></section>
<section class="wrap block" id="how">${sectionHead("一件旧物的旅程", "从你手里出发，到下一位主人手里，每一步都有记录。")}${journey()}</section>
${landingMap()}
<section class="band" id="roles"><div class="wrap">${sectionHead(demo ? "选一个身份，走一遍流程" : "五种身份，各管一段", demo ? "课堂演示账号共用密码 JxyDemo2026!，仅限本机。" : "机构账号由系统管理员创建，学校核实合作资格。")}<div class="role-grid">${demoRoles
    .map(
      ([username, name, text, image]) =>
        `<article class="role-card"><img src="${image}" alt="" loading="lazy"><div><h3>${name}</h3><p>${text}</p>${demo ? button("以此身份登录", "demo-account", username, "small dark") : ""}</div></article>`,
    )
    .join("")}</div></div></section>
<section class="wrap block promise"><div class="promise-photo"><img src="${scene("seedling")}" alt="" loading="lazy"></div><div class="promise-list">${sectionHead("三条让人放心的规则")}<ul><li>${icon("check")}<div><h3>交接要双方确认</h3><p>回收员登记数量、重量和照片，你确认后才算完成。有异议可以退回更正。</p></div></li><li>${icon("lock")}<div><h3>积分先冻结，领到再扣</h3><p>预约好物时冻结积分并预留库存。取消或超时自动解冻，现场核销后才扣除。</p></div></li><li>${icon("eye")}<div><h3>去向经学校审核后公开</h3><p>机构提交的处理结果和证明，学校审核通过后才会展示给捐出人。</p></div></li></ul></div></section>
<section class="wrap"><div class="join-banner"><img src="/images/wide-walk.webp" alt="" loading="lazy"><div class="join-copy"><h2>下一个需要它的人，<br>可能就在隔壁宿舍楼。</h2><div class="hero-actions">${button("注册校园账号", "open-register", "", "light large")}${button("登录", "open-login", "", "outline-light large")}</div></div></div></section>
</main>
${footer([
    [
      "参与",
      [
        ["捐出旧物", "open-login"],
        ["领取公益好物", "open-login"],
        ["注册校园账号", "open-register"],
      ],
    ],
    [
      "了解",
      [
        ["好物类别", "scroll-to", "categories"],
        ["如何运作", "scroll-to", "how"],
        [demo ? "体验身份" : "参与角色", "scroll-to", "roles"],
      ],
    ],
  ])}</div>`;
}
function footer(columns) {
  return `<footer class="site-footer"><div class="wrap footer-grid"><div class="footer-brand">${brand(state.boot ? "#overview" : "/")}<p>校园旧物公益回收与共享再利用平台。<br>把用不上的，交给用得上的人。</p></div>${columns
    .map(
      ([heading, links]) =>
        `<div><h3>${heading}</h3><ul>${links
          .map(([label, action, id = ""]) =>
            action.startsWith("#") || action.startsWith("/")
              ? `<li><a href="${action}">${label}</a></li>`
              : `<li>${button(label, action, id, "link")}</li>`,
          )
          .join("")}</ul></div>`,
    )
    .join(
      "",
    )}<div><h3>关于</h3><ul><li><a href="/credits.html">图片来源与致谢</a></li></ul></div></div><div class="wrap footer-note"><span>济续用 · 软件工程课程项目</span><span>页面照片来自 Unsplash 摄影师，按 Unsplash License 使用</span></div></footer>`;
}

/* ================= sign-in dialog ================= */
export function authPanel() {
  const register = state.authMode === "register";
  const demo = state.demo && !register;
  const domains = state.registration?.domains?.length
    ? state.registration.domains
    : ["tongji.edu.cn"];
  // 网站配置了发信就用邮箱验证码，否则由学校人工核验。
  const byCode = state.registration?.mode === "code";
  return `<div class="auth"><div class="auth-side"><img src="/images/tall-walk.webp" alt=""><p>把用不上的，<br>交给用得上的人。</p></div><div class="auth-main"><button class="icon-btn auth-close" data-action="close-dialog" type="button" aria-label="关闭">${icon("close")}</button><span class="brand-mark">${icon("leaf")}</span><h2 id="dialog-title">${register ? "注册校园账号" : "登录济续用"}</h2><p class="muted">${register ? (byCode ? `用 @${domains.join("、@")} 校园邮箱验证后注册，身份为学生 / 教职工。` : `填写学号/工号和 @${domains.join("、@")} 校园邮箱提交申请，学校核验通过后即可登录。`) : "登录后继续办理回收、领取和审核。"}</p><form id="auth-form">${
    register
      ? `${field("姓名", "name", "text", "", 'maxlength="40" autocomplete="name"')}${field("学号 / 工号", "studentId", "text", "", 'minlength="5" maxlength="12" pattern="[A-Za-z0-9]{5,12}" title="5–12 位数字或字母" autocomplete="off"')}${
          byCode
            ? `<div class="code-row">${field("校园邮箱", "email", "email", "", `maxlength="160" autocomplete="email" placeholder="学号或工号@${domains[0]}"`)}<button class="btn secondary" type="button" data-action="send-code">发送验证码</button></div>${field("邮箱验证码", "code", "text", "", 'inputmode="numeric" maxlength="6" pattern="[0-9]{6}" title="邮件里的 6 位数字" autocomplete="one-time-code" placeholder="邮件里的 6 位数字"')}<p class="code-note" data-code-note>验证码发到邮箱后 10 分钟内有效。</p>`
            : `${field("校园邮箱", "email", "email", "", `maxlength="160" autocomplete="email" placeholder="学号或工号@${domains[0]}"`)}<p class="code-note">姓名、学号/工号和邮箱会交给学校管理者核对，请如实填写。</p>`
        }`
      : ""
  }${field("账号", "username", "text", demo ? "student" : "", `minlength="4" maxlength="30" autocomplete="username"${register ? ' pattern="[A-Za-z0-9_]{4,30}" title="4–30 位字母、数字或下划线"' : ""}`)}${field(register ? "密码（至少 10 位）" : "密码", "password", "password", demo ? "JxyDemo2026!" : "", `minlength="${register ? 10 : 1}" maxlength="128" autocomplete="${register ? "new-password" : "current-password"}"`)}${register ? selectField("所在校区", "campus", ["四平路校区", "嘉定校区", "沪西校区", "沪北校区"]) : ""}<div class="form-error" role="alert"></div><button class="btn primary large wide" type="submit">${register ? (byCode ? "创建账号并登录" : "提交注册申请") : "登录"}</button></form><p class="auth-toggle">${register ? "已有账号？" : "还没有账号？"}${button(register ? "去登录" : "注册校园账号", register ? "login-form" : "register-form", "", "link")}</p>${
    demo
      ? `<div class="demo-accounts"><h3>课堂演示：选择体验身份</h3><div class="chip-row">${demoRoles
          .map(([id, label]) => button(label, "demo-account", id, "chip"))
          .join(
            "",
          )}</div><p>示例账号共用密码 JxyDemo2026!，仅限本机演示。选好身份后点“登录”。</p></div>`
      : ""
  }</div></div>`;
}

/* ================= signed-in shell ================= */
const views = {
  overview,
  donations: donationsView,
  batches: batchesView,
  market: marketView,
  reservations: reservationsView,
  points: pointsView,
  complaints: complaintsView,
  activities: activitiesView,
  locations: locationsView,
  map: mapView,
  issues: issuesView,
  reports: reportsView,
  institutions: institutionsView,
  settings: settingsView,
  accounts: accountsView,
  registrations: registrationsView,
  audit: auditView,
};
const tabLimit = 8;
export function renderShell() {
  const user = me(),
    items = navItems();
  if (!items.some((i) => i[0] === state.view)) state.view = "overview";
  const tab = ([id, ic, label]) =>
    `<a href="#${id}" class="tab ${state.view === id ? "active" : ""}" ${state.view === id ? 'aria-current="page"' : ""}>${icon(ic)}<span>${label}</span></a>`;
  const shown = items.slice(0, tabLimit),
    rest = items.slice(tabLimit),
    restActive = rest.find((i) => i[0] === state.view);
  const unread = state.boot.unreadNotifications;
  const searchable = user.role !== "admin";
  return `<div class="site"><header class="site-header"><div class="wrap header-row">${brand("#overview")}${
    searchable
      ? `<form id="search-form" class="search-pill" role="search"><label class="search-q">${icon("search")}<span class="sr-only">搜索公益好物</span><input id="site-search" type="search" placeholder="搜索公益好物，比如 台灯" value="${escape(state.query)}" autocomplete="off"></label><span class="search-divider" aria-hidden="true"></span><label class="search-where">${icon("pin")}<span class="sr-only">校区</span><select id="campus-filter">${options(["全部校区", ...state.boot.campuses], state.campus)}</select></label><button class="search-go" type="submit" aria-label="搜索">${icon("search")}</button></form>`
      : '<div class="header-spacer"></div>'
  }<div class="header-actions">${user.role === "member" ? button(`${icon("plus")}<span>捐出旧物</span>`, "new-donation", "", "primary header-cta") : ""}${
    ["member", "collector"].includes(user.role)
      ? `<button type="button" class="icon-btn bell" data-action="notifications" aria-label="站内通知${unread ? `，${unread} 条未读` : ""}">${icon("bell")}${unread ? `<span class="bell-count">${unread > 99 ? "99+" : unread}</span>` : ""}</button>`
      : ""
  }<details class="account-menu"><summary aria-label="账号菜单"><span class="avatar">${escape(user.name.slice(0, 1))}</span><span class="account-who"><strong>${escape(user.name)}</strong><small>${roles[user.role]}</small></span>${icon("chevron")}</summary><div class="menu"><p class="menu-head">${escape(user.username)} · ${escape(user.campus)}</p><button type="button" data-action="profile">${icon("user")}个人资料</button><a href="/" target="_blank" rel="noopener">${icon("external")}在新窗口登录其他账号</a><button type="button" data-action="logout">${icon("log")}退出登录</button></div></details></div></div><nav class="tabs" aria-label="主导航"><div class="wrap tabs-row">${shown.map(tab).join("")}${
    rest.length
      ? `<details class="tabs-more"><summary class="tab ${restActive ? "active" : ""}">${icon("more")}<span>${restActive ? restActive[2] : "更多"}</span></summary><div class="menu">${rest
          .map(
            ([id, ic, label]) =>
              `<a href="#${id}" ${state.view === id ? 'aria-current="page"' : ""}>${icon(ic)}${label}</a>`,
          )
          .join("")}</div></details>`
      : ""
  }</div></nav></header>${state.boot.demo ? '<div class="demo-bar"><div class="wrap"><span class="demo-dot"></span>课程演示环境，以下为本地样例和操作数据。数值标准待甲方确认。</div></div>' : ""}<main id="main" tabindex="-1" class="wrap page view-${state.view}">${views[state.view]()}</main>${footer([
    ["常用", items.slice(0, 5).map(([id, , label]) => [label, "#" + id])],
    [
      "账号",
      [
        ["个人资料", "profile"],
        ["退出登录", "logout"],
      ],
    ],
  ])}</div>`;
}

/* ================= shared pieces ================= */
const journeyNames = ["提交", "预约", "交接", "分类计分", "机构处理"];
function doneSteps(d) {
  if (d.result) return 5;
  const known = {
    draft: 0,
    submitted: 1,
    pending: 2,
    assigned: 2,
    assignment_rejected: 2,
    accepted: 2,
    pending_fixed: 2,
    awaiting_confirmation: 2,
    collected: 3,
    classified: 4,
  }[d.status];
  return known ?? (d.classified_at ? 4 : d.confirmed_at ? 3 : d.appointment ? 2 : 1);
}
export function progress(d) {
  const stopped = ["cancelled", "voided", "terminated"].includes(d.status),
    done = doneSteps(d);
  return `<ol class="steps ${stopped ? "stopped" : ""}" aria-label="办理进度，已完成 ${done} / 5 步">${journeyNames.map((name, i) => `<li class="${i < done ? "done" : i === done && !stopped ? "current" : ""}"><span>${name}</span></li>`).join("")}</ol>`;
}
function itemCard(l) {
  const member = me().role === "member";
  const action = member && l.status === "approved" ? "reserve" : "listing-detail";
  return `<article class="item-card"><button type="button" class="item-media" data-action="listing-detail" data-id="${l.id}" aria-label="查看 ${escape(l.title)}">${picture(l)}<span class="chip over">${escape(l.category)}</span><span class="hang-tag price"><b>${l.points}</b> 积分</span></button><div class="item-body"><h3>${escape(l.title)}</h3><p class="item-when">${icon("pin")}<span>${escape(l.campus)} · ${escape(l.pickup)}</span></p><p class="item-desc">${escape(l.item_condition)}。${escape(l.description)}</p><div class="item-foot"><span class="item-stock">${l.available > 0 ? `可预约 <b>${l.available}</b> 件` : "暂时约满"}<small>每人限 ${l.per_person_limit} 件 · ${dayOnly(l.pickup_end)} 前领取</small></span>${member && l.available < 1 ? button("已约满", "listing-detail", l.id, "small ghost") : button(member ? "预约" : "详情", action, l.id, member ? "small primary" : "small ghost")}</div></div></article>`;
}
function donationRow(d) {
  const r = me().role;
  const schedule = d.appointment
    ? `${when(d.appointment)} · ${escape(d.method)} · ${escape(d.campus)} ${escape(d.location)}`
    : "尚未预约回收";
  return `<article class="row-card"><div class="row-media">${picture(d)}</div><div class="row-main"><div class="row-top"><span class="row-id">提交单 #JX${pad(d.id)} · ${escape(d.category) || "未选类别"}${r !== "member" && d.donor_name ? ` · ${escape(d.donor_name)}` : ""}</span>${badge(d.status)}</div><h3>${escape(d.title) || "未命名草稿"}</h3><p class="row-when">${icon("calendar")}${schedule}</p>${d.change_id ? `<p class="row-flag">${icon("swap")}改约申请等待另一方确认</p>` : ""}${d.open_issues ? `<p class="row-flag bad">${icon("alert")}交接异常等待学校核实</p>` : ""}${d.status === "accepted" && d.departed_at ? `<p class="row-flag live">${icon("bike")}${d.arrived_at ? "回收员已到达约定地点" : "回收员正在赶来，点详情看实时位置"}</p>` : ""}${progress(d)}</div><div class="row-side"><p class="row-amount">${d.actual_quantity ?? d.quantity ? `<b>${d.actual_quantity ?? d.quantity}</b> 件` : `<small>数量未填</small>`}${d.weight ? `<small>${num(d.weight)} kg</small>` : ""}</p>${button("详情与操作", "donation-detail", d.id, "small ghost")}</div></article>`;
}
function donationList(rows, emptyText = "提交旧物后再预约上门或固定投放。") {
  return rows.length
    ? `<div class="row-list">${rows.map(donationRow).join("")}</div>`
    : empty(
        "这里还没有旧物记录",
        emptyText,
        me().role === "member"
          ? button(`${icon("plus")} 捐出第一件旧物`, "new-donation", "", "primary")
          : "",
        scene("handover"),
      );
}
const statTile = (label, value, unit, ic) =>
  `<div class="stat"><span class="stat-icon">${icon(ic)}</span><div><strong>${num(value)}<small>${unit}</small></strong><span>${label}</span></div></div>`;
const impact = () => {
  const s = state.boot.summary;
  return `<section class="impact">${statTile("全校已确认交接", s.items, "件", "box")}${statTile("已审核处理重量", s.weight, "kg", "leaf")}${statTile("公益好物被领走", s.claims, "件", "heart")}${statTile("机构处理完成", s.processed, "批", "check")}</section>`;
};
const todoTile = (count, label, href, ic, urgent = false) =>
  `<a class="todo-tile ${count ? (urgent ? "urgent" : "active") : ""}" href="${href}"><span class="todo-icon">${icon(ic)}</span><strong>${count}</strong><span>${label}</span></a>`;
function greeting() {
  const hour = new Date().getHours();
  return hour < 5 ? "夜深了" : hour < 11 ? "早上好" : hour < 13 ? "中午好" : hour < 18 ? "下午好" : "晚上好";
}
const today = () =>
  new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "long",
    day: "numeric",
    weekday: "long",
  }).format(new Date());
function welcome(sub, actionsHtml, aside) {
  return `<section class="welcome"><div class="welcome-text"><p class="welcome-date">${today()}</p><h1>${greeting()}，${escape(me().name)}</h1><p class="welcome-sub">${sub}</p>${actionsHtml ? `<div class="welcome-actions">${actionsHtml}</div>` : ""}</div>${aside}</section>`;
}
const welcomePhoto = (image, caption) =>
  `<figure class="welcome-photo"><img src="${image}" alt=""><figcaption class="hang-tag">${caption}</figcaption></figure>`;

/* ================= overview ================= */
function memberTodos() {
  const todos = [];
  for (const d of state.donations) {
    const open = (label, text, primary = true) =>
      todos.push({ d, label, text, primary });
    if (d.status === "awaiting_confirmation" && !d.open_issues)
      open("核对并确认", "回收员已登记交接，等你核对数量、重量和照片。");
    else if (d.status === "accepted" && d.departed_at)
      open(
        "看实时位置",
        d.arrived_at
          ? "回收员已到达约定地点，等你当面交接。"
          : "回收员已出发，正在赶来。",
      );
    else if (d.status === "accepted" && d.change_id && d.proposer_id !== me().id)
      open("回应改约", "回收员提出了新的时间或地点，原安排暂时有效。");
    else if (d.status === "submitted")
      open("去预约", "信息已提交，还没有选回收方式和时间。");
    else if (d.status === "draft") open("继续填写", "草稿还没提交。", false);
  }
  const pickups = state.reservations.filter((r) => r.status === "reserved");
  const replies = state.complaints.filter(
    (c) => c.user_id === me().id && c.status === "awaiting_confirmation",
  );
  if (!todos.length && !pickups.length && !replies.length) return "";
  return `<section class="block">${sectionHead("接下来要做的")}<div class="todo-list">${todos
    .slice(0, 4)
    .map(
      ({ d, label, text, primary }) =>
        `<article class="todo"><div class="todo-thumb">${picture(d)}</div><div><h3>${escape(d.title) || "未命名草稿"}</h3><p>${text}</p></div>${button(label, "donation-detail", d.id, primary ? "small primary" : "small ghost")}</article>`,
    )
    .join("")}${pickups
    .slice(0, 2)
    .map(
      (r) =>
        `<article class="todo"><div class="todo-thumb"><img class="cover" src="${scene("tote")}" alt=""></div><div><h3>${escape(r.title)}</h3><p>${date(r.expires_at)} 前到 ${escape(r.pickup)} 领取。</p></div><a class="btn small primary" href="#reservations">看领取凭证</a></article>`,
    )
    .join("")}${replies
    .slice(0, 2)
    .map(
      (c) =>
        `<article class="todo"><div class="todo-thumb"><img class="cover" src="${scene("writing")}" alt=""></div><div><h3>${escape(c.subject)}</h3><p>学校已答复，等你确认结案或申请复核。</p></div><a class="btn small primary" href="#complaints">查看答复</a></article>`,
    )
    .join("")}</div></section>`;
}
function pointsCard() {
  const b = state.boot;
  return `<a class="points-card" href="#points"><span class="points-hole" aria-hidden="true"></span><small>我的可用积分</small><strong>${num(b.balance)}</strong><span>${b.frozen ? `另有 ${num(b.frozen)} 分冻结中` : "交接确认并分类后到账"}</span><em>查看积分明细</em></a>`;
}
function listingsRow(heading, desc) {
  const rows = state.listings.filter((l) => l.status === "approved").slice(0, 4);
  return `<section class="block">${sectionHead(heading, desc, more("#market", "查看全部好物"))}${rows.length ? `<div class="item-grid">${rows.map(itemCard).join("")}</div>` : empty("暂时没有上架的好物", "机构处理完成、学校审核通过后会出现在这里。", "", scene("rack"))}</section>`;
}
function pointsRow() {
  const open = state.locations.filter((p) => p.enabled).slice(0, 3);
  if (!open.length) return "";
  const images = [scene("bikes"), scene("bins"), scene("lawn")];
  return `<section class="block">${sectionHead("就近的固定投放点", "预约“定点回收”后，在开放时间内送到即可。")}<div class="place-grid">${open
    .map(
      (p, i) =>
        `<article class="place-card"><img src="${images[i % 3]}" alt="" loading="lazy"><div><h3>${escape(p.name)}</h3><p>${icon("pin")}${escape(p.campus)} · ${escape(p.location)}</p><p>${icon("clock")}${escape(p.hours)}</p><p class="place-accepts">接收：${p.categories.map(escape).join("、")}</p></div></article>`,
    )
    .join("")}</div></section>`;
}
function overview() {
  return overviewBody() + overviewMap();
}
function overviewBody() {
  const { user, my } = state.boot;
  const role = user.role;
  if (role === "admin")
    return `${welcome("账号、角色和审计记录，是校园服务稳定运行的基础。", button(`${icon("plus")} 新建账号`, "new-account", "", "primary"), welcomePhoto(scene("laptop"), "系统管理"))}<section class="todo-tiles">${todoTile(state.users.filter((u) => u.enabled).length, "启用账号", "#accounts", "users")}${todoTile(state.users.filter((u) => u.role === "institution").length, "机构账号", "#accounts", "building")}${todoTile(state.users.filter((u) => !u.enabled).length, "已停用账号", "#accounts", "lock")}${todoTile(state.audit.length, "最近操作记录", "#audit", "shield")}</section><section class="block">${sectionHead("协作账号", "", more("#accounts", "管理全部账号"))}${accountTable(state.users.slice(0, 6))}</section>`;
  if (role === "member") {
    const parts = [];
    if (my.pending) parts.push(`${my.pending} 件旧物正在办理`);
    if (my.reservations) parts.push(`${my.reservations} 份好物等你领取`);
    const quick = [
      ["捐出旧物", "写两句说明就能提交", scene("handover"), "new-donation"],
      ["逛公益好物", "用积分带走需要的", scene("rack"), "#market"],
      ["我的领取", "查看凭证和领取时间", scene("tote"), "#reservations"],
      ["活动参与", "线下公益活动记录", scene("market"), "#activities"],
    ];
    return `${welcome(parts.length ? parts.join("，") + "。" : "还没有进行中的事项，从捐出一件旧物开始吧。", `${button(`${icon("plus")} 捐出旧物`, "new-donation", "", "primary large")}<a class="btn ghost large" href="#market">逛公益好物</a>`, pointsCard())}${memberTodos()}<section class="quick-grid">${quick
      .map(([heading, text, image, target]) =>
        target.startsWith("#")
          ? `<a class="quick-tile" href="${target}"><img src="${image}" alt="" loading="lazy"><span><b>${heading}</b>${text}</span></a>`
          : `<button type="button" class="quick-tile" data-action="${target}"><img src="${image}" alt="" loading="lazy"><span><b>${heading}</b>${text}</span></button>`,
      )
      .join("")}</section>${listingsRow("等你带走的好物", "预约时冻结积分，现场领取核销后才扣除。")}<section class="block">${sectionHead("我的旧物进展", "", more("#donations", "查看全部记录"))}${donationList(state.donations.slice(0, 3))}</section>${pointsRow()}<section class="block">${sectionHead("全校一起做到的")}${impact()}</section><section class="block">${sectionHead("一件旧物的旅程")}${journey(true)}</section>`;
  }
  if (role === "collector") {
    const mine = state.donations;
    const assigned = mine.filter((d) => d.status === "assigned").length,
      handover = mine.filter((d) => ["accepted", "pending_fixed"].includes(d.status)).length,
      classify = mine.filter((d) => d.status === "collected").length,
      change = mine.filter((d) => d.status === "accepted" && d.change_id && d.proposer_id !== user.id).length;
    const upcoming = mine
      .filter((d) => ["assigned", "accepted", "pending_fixed", "awaiting_confirmation", "collected"].includes(d.status))
      .sort((a, b) => String(a.appointment).localeCompare(String(b.appointment)))
      .slice(0, 4);
    return `${welcome(assigned + handover + classify ? `有 ${assigned} 单等你接、${handover} 单待交接、${classify} 单待分类。` : "目前没有待办任务，学校派单后会出现在这里。", `<a class="btn primary large" href="#donations">进入回收工作台</a>`, welcomePhoto(scene("bike"), "回收任务"))}<section class="todo-tiles">${todoTile(assigned, "待接单", "#donations", "mail", true)}${todoTile(handover, "待交接", "#donations", "box")}${todoTile(classify, "待分类计分", "#donations", "tag")}${todoTile(change, "改约待回应", "#donations", "swap", true)}</section><section class="block">${sectionHead("接下来的任务", "按预约时间排序。", more("#donations", "全部任务"))}${donationList(upcoming, "学校分配上门任务或用户预约点位后会显示在这里。")}</section>${listingsRow("公益好物", "你经手的旧物，处理后可能出现在这里。")}`;
  }
  if (role === "institution") {
    const b = state.batches,
      own = (x) => x.institution_id === user.id;
    const claimable = b.filter((x) => x.status === "published" && x.eligible).length,
      receive = b.filter((x) => own(x) && x.status === "claimed").length,
      working = b.filter((x) => own(x) && x.status === "received" && x.result_status !== "pending").length,
      redo = b.filter((x) => own(x) && x.result_status === "rejected").length,
      listable = b.filter((x) => own(x) && x.status === "processed" && x.result_status === "approved" && x.stock_state === "in_stock" && x.usable).length;
    return `${welcome(claimable + receive + working ? `有 ${claimable} 个批次可认领、${receive} 个待接收、${working} 个待登记处理。` : "目前没有待办批次，学校发布后会出现在这里。", `<a class="btn primary large" href="#batches">查看批次流转</a>${button("申请公益上架", "new-listing", "", "ghost large")}`, welcomePhoto(scene("sorting"), "批次处理"))}<section class="todo-tiles">${todoTile(claimable, "可认领批次", "#batches", "mail", true)}${todoTile(receive, "待核对接收", "#batches", "box")}${todoTile(working, "待登记处理", "#batches", "truck")}${todoTile(redo, "退回待重交", "#batches", "alert", true)}${todoTile(listable, "可申请上架", "#batches", "bag")}</section><section class="block">${sectionHead("最近的批次", "", more("#batches", "全部批次"))}${batchList(b.slice(0, 3))}</section>${listingsRow("已上架的公益好物", "")}`;
  }
  // school
  const d = state.donations,
    b = state.batches;
  const dispatch = d.filter((x) => ["pending", "assignment_rejected"].includes(x.status)).length,
    issues = state.issues.filter((x) => x.status === "open").length,
    drafts = b.filter((x) => x.status === "draft").length,
    receipt = b.filter((x) => x.status === "receipt_issue").length,
    results = b.filter((x) => x.result_status === "pending").length,
    items = state.listings.filter((x) => x.status === "pending").length,
    tickets = state.complaints.filter((x) => ["open", "appealed"].includes(x.status)).length,
    overdue = state.stats?.overdue || 0,
    signups = state.registrations.length;
  const total = dispatch + issues + results + items + tickets + receipt + signups;
  return `${welcome(total ? `今天有 ${total} 件事等你处理。` : "目前没有待处理事项。", `<a class="btn primary large" href="#donations">回收工作台</a>${button(`${icon("check")} 核销领取码`, "redeem", "", "ghost large")}`, welcomePhoto(scene("lawn"), "学校管理"))}<section class="todo-tiles">${todoTile(dispatch, "待派单", "#donations", "truck", true)}${todoTile(issues, "交接异常", "#issues", "alert", true)}${todoTile(drafts, "待发布批次", "#batches", "box")}${todoTile(receipt, "接收差异", "#batches", "alert", true)}${todoTile(results, "待审核处理结果", "#batches", "eye", true)}${todoTile(items, "待审核物品", "#market", "bag", true)}${todoTile(tickets, "待处理投诉", "#complaints", "help", true)}${todoTile(overdue, "超期批次", "#reports", "clock", true)}${todoTile(signups, "待核验注册", "#registrations", "user", true)}</section><section class="block">${sectionHead("全校数据", "", more("#reports", "数据统计"))}${impact()}</section><section class="block">${sectionHead("最近的回收记录", "", more("#donations", "回收工作台"))}${donationList(d.slice(0, 4), "师生提交并预约后会显示在这里。")}</section>${listingsRow("在架的公益好物", "")}`;
}

/* ================= donations ================= */
const donationFilters = {
  全部: () => true,
  草稿与待预约: (d) => ["draft", "submitted"].includes(d.status),
  待交接: (d) =>
    [
      "pending",
      "assigned",
      "assignment_rejected",
      "accepted",
      "pending_fixed",
      "awaiting_confirmation",
    ].includes(d.status),
  已交接: (d) => ["collected", "classified"].includes(d.status),
  已结束: (d) => ["cancelled", "voided", "terminated"].includes(d.status),
};
const chips = (names, counts = {}) =>
  `<div class="chip-row filters" role="group" aria-label="筛选">${names
    .map(
      (name) =>
        `<button type="button" class="btn chip ${state.filter === name ? "active" : ""}" data-action="filter" data-id="${escape(name)}" aria-pressed="${state.filter === name}">${escape(name)}${counts[name] !== undefined ? `<small>${counts[name]}</small>` : ""}</button>`,
    )
    .join("")}</div>`;
function donationsView() {
  const r = me().role;
  const names = Object.keys(donationFilters);
  if (!donationFilters[state.filter]) state.filter = "全部";
  const counts = Object.fromEntries(
    names.map((n) => [n, state.donations.filter(donationFilters[n]).length]),
  );
  return `${pageHead({
    heading: r === "member" ? "我的旧物" : "回收工作台",
    desc:
      r === "school"
        ? "学校分配上门任务，固定投放由所选点位办理。未合批的记录可以核实撤销。"
        : r === "collector"
          ? "接单、交接、登记异常和初步分类都在这里办理。"
          : "从提交、预约、交接到机构处理，每一步都能追踪。",
    action: r === "member" ? button(`${icon("plus")} 捐出旧物`, "new-donation", "", "primary large") : "",
    image: scene(r === "collector" ? "bike" : "handover"),
  })}${chips(names, counts)}${donationList(state.donations.filter(donationFilters[state.filter]), r === "member" ? "提交旧物后再预约上门或固定投放。" : "这个筛选下没有记录。")}`;
}

/* ================= batches ================= */
function batchCard(b) {
  const first = b.items[0];
  return `<article class="row-card batch"><div class="row-media">${first ? picture(first) : `<img class="cover" src="${scene("sorting")}" alt="">`}${b.items.length > 1 ? `<span class="chip over">共 ${b.items.length} 个来源</span>` : ""}</div><div class="row-main"><div class="row-top"><span class="row-id">批次 #PC${pad(b.id)} · ${escape(b.route)}</span>${badge(b.status, "batch")}</div><h3>${escape(b.title)}</h3><p class="row-when">${icon("building")}${escape(b.institution_name) || "等待机构认领"}</p><p class="row-note">接收要求：${escape(b.requirements)}</p><details class="row-details"><summary>来源清单（${b.items.length}）</summary><ul>${b.items.map((i) => `<li>#JX${pad(i.id)} ${escape(i.title)} · ${i.quantity} 件 · ${escape(i.classification)}</li>`).join("")}</ul></details>${b.receive_note ? `<p class="notice">接收记录：${escape(b.receive_note)}</p>` : ""}${b.latest_result_id ? `<div class="response"><small>最新处理修订 · ${b.progress === "completed" ? "处理完成" : "处理中"} · ${statusLabel(b.result_status, "result")}</small>${b.result ? `<p>${escape(b.result)}</p>` : ""}${gallery(b.proofs)}${b.review_note ? `<p>审核说明：${escape(b.review_note)}</p>` : ""}</div>` : ""}</div><div class="row-side"><p class="row-amount"><b>${b.quantity}</b> 件<small>${num(b.weight)} kg</small></p>${button("批次操作", "batch-actions", b.id, "small primary")}</div></article>`;
}
const batchList = (rows) =>
  rows.length
    ? `<div class="row-list">${rows.map(batchCard).join("")}</div>`
    : empty("暂无流转批次", "回收员完成分类后，学校在这里建立并发布批次。", "", scene("sorting"));
function batchesView() {
  const r = me().role;
  return `${pageHead({
    heading: "批次流转",
    desc: "已分类的旧物由学校合批发布，机构按接收范围认领。处理证明经学校审核后才向捐出人展示。",
    action: r === "school" ? button(`${icon("plus")} 建立批次`, "new-batch", "", "primary large") : "",
    image: scene("sorting"),
  })}${batchList(state.batches)}`;
}

/* ================= market ================= */
function marketView() {
  const role = me().role;
  const query = state.query.trim().toLowerCase();
  if (state.filter !== "全部" && !state.boot.categories.includes(state.filter)) state.filter = "全部";
  const visible = state.listings.filter(
    (l) =>
      (state.filter === "全部" || l.category === state.filter) &&
      (state.campus === "全部校区" || l.campus === state.campus) &&
      `${l.title} ${l.description} ${l.category}`.toLowerCase().includes(query),
  );
  const onShelf = visible.filter((l) => l.status === "approved"),
    others = visible.filter((l) => l.status !== "approved");
  const filtered = query || state.filter !== "全部" || state.campus !== "全部校区";
  return `${pageHead({
    heading: role === "school" ? "公益物品审核" : "公益好物",
    desc: "预约时冻结积分并预留物品，学校核对交付后才正式扣除。",
    action: role === "institution" ? button(`${icon("plus")} 申请上架`, "new-listing", "", "primary large") : "",
    image: scene("rack"),
  })}<div class="category-chips" role="group" aria-label="按类别筛选"><button type="button" class="category-chip ${state.filter === "全部" ? "active" : ""}" data-action="filter" data-id="全部" aria-pressed="${state.filter === "全部"}"><span class="category-chip-all">${icon("grid")}</span>全部</button>${state.boot.categories
    .map(
      (c) =>
        `<button type="button" class="category-chip ${state.filter === c ? "active" : ""}" data-action="filter" data-id="${escape(c)}" aria-pressed="${state.filter === c}"><img src="${categoryImage(c, 0)}" alt="">${escape(c)}</button>`,
    )
    .join("")}</div><p class="result-line">${filtered ? `找到 ${onShelf.length} 件在架好物${query ? `，关键词“${escape(state.query.trim())}”` : ""}${state.campus !== "全部校区" ? `，${escape(state.campus)}` : ""}。${button("清除筛选", "clear-search", "", "link")}` : `共 ${onShelf.length} 件在架好物。`}</p>${onShelf.length ? `<div class="item-grid">${onShelf.map(itemCard).join("")}</div>` : empty(filtered ? "没有符合条件的好物" : "暂时没有上架的好物", filtered ? "换个关键词，或者清除筛选看看全部。" : "机构处理完成、学校审核通过后会出现在这里。", filtered ? button("清除筛选", "clear-search", "", "ghost") : "", scene("rack"))}${
    others.length
      ? `<section class="block">${sectionHead("审核与历史记录", role === "school" ? "待审核的物品需要核对在库状态和资料。" : "")}<div class="table-wrap"><table><thead><tr><th>物品</th><th>状态</th><th>审核说明</th><th>操作</th></tr></thead><tbody>${others
          .map(
            (l) =>
              `<tr><td><div class="cell-item"><span class="cell-thumb">${picture(l)}</span><span><strong>${escape(l.title)}</strong><small>${escape(l.publisher_name)} · 来源${l.batch_id ? "批次 #PC" + pad(l.batch_id) : "课堂初始库存"}</small></span></div></td><td>${badge(l.status, "listing")}</td><td>${escape(l.review_note) || "等待审核"}</td><td class="cell-actions">${button("详情", "listing-detail", l.id, "small ghost")}${role === "school" && l.status === "pending" ? button("审核", "review-listing", l.id, "small primary") : ""}${role === "institution" && l.status === "rejected" ? button("修改重交", "edit-listing", l.id, "small primary") : ""}</td></tr>`,
          )
          .join("")}</tbody></table></div></section>`
      : ""
  }`;
}

/* ================= reservations ================= */
const groupCode = (code) => String(code || "").replace(/(.{4})(?=.)/g, "$1 ");
function ticket(r) {
  const school = me().role === "school";
  const listing = state.listings.find((l) => l.id === r.listing_id);
  const live = r.status === "reserved";
  return `<article class="ticket ${live ? "live" : ""}"><div class="ticket-media">${picture({ ...r, id: r.listing_id }, { category: listing?.category, seed: r.listing_id })}</div><div class="ticket-main"><div class="row-top"><span class="row-id">领取 #LY${pad(r.id)}${school ? ` · ${escape(r.recipient_name)}` : ""}</span>${badge(r.status)}</div><h3>${escape(r.title)}</h3><p class="row-when">${icon("pin")}${escape(r.campus)} · ${escape(r.pickup)}</p><p class="row-when">${icon("calendar")}${date(r.pickup_start)} 至 ${date(r.pickup_end)}</p><p class="ticket-cost">${r.quantity} 件 · ${r.cost} ${live ? "积分冻结中" : r.status === "redeemed" ? "积分已扣除" : "积分已解冻"}</p></div><div class="ticket-stub">${live ? `<small>现场领取凭证</small><strong class="ticket-code">${escape(groupCode(r.code))}</strong><small>有效至 ${date(r.expires_at)}</small>` : `<small>${statusLabel(r.status)}</small><strong class="ticket-code muted">${r.status === "redeemed" ? date(r.redeemed_at) : "—"}</strong>`}<div class="ticket-actions">${live ? (school ? button("核销交付", "redeem", r.code, "small primary") : button("取消预约", "cancel-reservation", r.id, "small ghost")) : ""}${!school ? button("反馈问题", "new-complaint", `reservation:${r.id}`, "small link") : ""}</div></div></article>`;
}
function reservationsView() {
  const school = me().role === "school";
  return `${pageHead({
    heading: school ? "领取核销" : "我的领取",
    desc: school
      ? "现场核对凭证、物品和数量，交付后再核销。库存归零时自动下架。"
      : "领取前积分处于冻结状态。取消或超时会解冻积分、释放物品。",
    action: school ? button(`${icon("check")} 输入领取码`, "redeem", "", "primary large") : "",
    image: scene("tote"),
  })}${state.reservations.length ? `<div class="ticket-list">${state.reservations.map(ticket).join("")}</div>` : empty(school ? "还没有领取预约" : "你还没有预约过好物", school ? "师生预约后会显示在这里。" : "去公益好物看看有没有需要的。", school ? "" : '<a href="#market" class="btn primary">逛公益好物</a>', scene("tote"))}`;
}

/* ================= points ================= */
function pointsView() {
  const l = state.ledger,
    rules = state.boot.settings.rules || [];
  return `${pageHead({
    heading: "我的积分",
    desc: "交接确认并完成分类后，按分类时生效的规则发放。积分不能兑现或转让。",
    action: button(`${icon("download")} 公益参与记录`, "certificate", "", "ghost large"),
  })}<section class="points-panel"><div class="points-main"><small>可用积分</small><strong>${num(l.balance)}</strong><dl><div><dt>已到账</dt><dd>${num(l.total)}</dd></div><div><dt>冻结中</dt><dd>${num(l.frozen)}</dd></div></dl><p>冻结的积分在领取核销后扣除，取消或超时会回到可用。</p></div><div class="points-photo"><img src="${scene("seedling")}" alt=""></div></section><div class="two-col"><section class="block">${sectionHead("积分流水")}${
    l.entries.length
      ? `<ul class="ledger">${l.entries.map((e) => `<li><span class="ledger-icon ${e.delta > 0 ? "plus" : e.delta < 0 ? "minus" : ""}">${icon(e.delta > 0 ? "plus" : e.delta < 0 ? "arrow" : "lock")}</span><div><strong>${escape(e.reason)}</strong><small>${date(e.created_at)}</small></div><b class="${e.delta > 0 ? "plus" : e.delta < 0 ? "minus" : ""}">${e.delta > 0 ? "+" : ""}${e.delta}</b></li>`).join("")}</ul>`
      : empty("还没有积分流水", "捐出的旧物完成交接和分类后，积分会记在这里。", "", scene("seedling"))
  }</section><aside class="block side-panel">${sectionHead(`当前积分规则 v${state.boot.settings.pointRuleVersion}`)}<ul class="rule-list">${rules.map((r) => `<li><span>${escape(r.category)}</span><b>${num(r.rate)} 分 / ${r.basis === "weight" ? "kg" : "件"}</b></li>`).join("")}</ul><p class="muted">按实际数量或重量乘以单价后向下取整。规则调整不影响已发放的积分。</p></aside></div>`;
}

/* ================= complaints ================= */
function complaintCard(c) {
  const school = me().role === "school";
  const mine = c.user_id === me().id;
  return `<article class="thread"><header><div><span class="row-id">反馈 #FK${pad(c.id)} · ${escape(c.problem_type)} · ${c.target_type === "donation" ? "提交单" : "领取预约"} #${c.target_id}</span><h3>${escape(c.subject)}</h3></div>${badge(c.status, "complaint")}</header><div class="bubble"><span class="avatar small">${escape((c.complainant || "?").slice(0, 1))}</span><div><p class="bubble-meta">${escape(c.complainant)} · ${date(c.created_at)}</p><p>${escape(c.content)}</p><p class="notice">期望结果：${escape(c.expected)}</p>${gallery(c.evidence)}</div></div>${c.response ? `<div class="bubble reply"><span class="avatar small">${escape((c.handler || "校").slice(0, 1))}</span><div><p class="bubble-meta">${escape(c.handler)} 的答复</p><p><b>理由：</b>${escape(c.reason)}</p><p><b>办法：</b>${escape(c.response)}</p></div></div>` : ""}${c.appeal ? `<p class="notice warn">复核申请：${escape(c.appeal)}</p>` : ""}${c.messages.length ? `<details class="row-details"><summary>历史材料与答复（${c.messages.length}）</summary>${c.messages.map((m) => `<div class="response"><small>${escape(m.actor)} · ${date(m.created_at)} · ${{ supplement: "追加材料", resolution: "学校答复", review_resolution: "复核答复", appeal: "复核申请" }[m.kind] || escape(m.kind)}</small><p>${escape(m.content)}</p>${gallery(m.photos)}</div>`).join("")}</details>` : ""}<div class="record-actions">${mine && c.status === "awaiting_confirmation" ? button("认可并结案", "confirm-complaint", c.id, "small primary") + (!c.appeal ? button("申请复核", "appeal", c.id, "small ghost") : "") : ""}${school && ["open", "appealed"].includes(c.status) ? button("处理答复", "resolve-complaint", c.id, "small primary") : ""}${c.status !== "closed" ? button("追加材料", "supplement-complaint", c.id, "small ghost") : ""}${school && c.status !== "closed" ? button("授权相关人员", "authorize-complaint", c.id, "small link") + button("积分更正", "adjust-points", c.id, "small link") : ""}</div></article>`;
}
function complaintsView() {
  const school = me().role === "school";
  return `${pageHead({
    heading: school ? "投诉与复核" : "投诉与协助",
    desc: "可以追加材料、查看处理理由与办法。认可后由投诉人确认结案，不认可可以申请一次复核。",
    action: !school ? button(`${icon("plus")} 提交投诉`, "new-complaint", "", "primary large") : "",
    image: scene("writing"),
  })}${state.complaints.length ? `<div class="thread-list">${state.complaints.map(complaintCard).join("")}</div>` : empty("没有反馈工单", school ? "师生提交投诉后会显示在这里。" : "办理中遇到问题，可以关联具体记录提交投诉。", "", scene("writing"))}`;
}

/* ================= activities ================= */
function activitiesView() {
  const school = me().role === "school";
  return `${pageHead({
    heading: school ? "活动核实" : "活动参与",
    desc: "学校核实线下公益活动的参与情况，保留证明和计分依据。",
    action: school ? button(`${icon("plus")} 核实活动记录`, "new-activity", "", "primary large") : "",
    image: scene("market"),
  })}${
    state.activities.length
      ? `<div class="card-grid">${state.activities.map((a) => `<article class="info-card"><div class="row-top"><span class="row-id">${escape(a.activity_code)}</span>${badge(a.status, "activity")}</div><h3>${escape(a.title)}</h3><p class="info-points"><b>+${a.points}</b> 积分 · ${escape(a.participant)}</p><p class="notice">${escape(a.note)}</p><p class="muted">核实人 ${escape(a.verifier)} · ${date(a.created_at)}</p>${gallery(a.proofs)}${school && a.status === "confirmed" ? `<div class="record-actions">${button("核实撤销", "void-activity", a.id, "small danger")}</div>` : ""}</article>`).join("")}</div>`
      : empty("还没有活动参与记录", school ? "核实成员的线下活动参与后，积分会自动发放。" : "参加学校组织的线下公益活动后，由学校在这里登记。", "", scene("market"))
  }`;
}

/* ================= locations ================= */
function locationsView() {
  const images = [scene("bikes"), scene("bins"), scene("lawn")];
  return `${pageHead({
    heading: "回收点",
    desc: "维护固定投放点的位置、开放时间、接收类别和工作人员。",
    action: button(`${icon("plus")} 新增回收点`, "edit-location", "", "primary large"),
    image: scene("bins"),
  })}${
    state.locations.length
      ? `<div class="place-grid">${state.locations.map((p, i) => `<article class="place-card ${p.enabled ? "" : "off"}"><img src="${images[i % 3]}" alt="" loading="lazy"><div><div class="row-top"><span class="row-id">${escape(p.campus)}</span><span class="badge ${p.enabled ? "green" : "gray"}">${p.enabled ? "开放中" : "已停用"}</span></div><h3>${escape(p.name)}</h3><p>${icon("pin")}${escape(p.location)}</p><p>${icon("clock")}${escape(p.hours)}</p><p>${icon("user")}${escape(p.contact)}</p><p class="place-accepts">接收：${p.categories.map(escape).join("、")}</p>${button("编辑点位", "edit-location", p.id, "small ghost")}</div></article>`).join("")}</div>`
      : empty("还没有回收点", "新增固定投放点后，师生预约时就能选择。", "", scene("bins"))
  }`;
}

/* ================= map ================= */
const liveStatuses = [
  "pending",
  "assigned",
  "assignment_rejected",
  "accepted",
  "pending_fixed",
  "awaiting_confirmation",
];
const knownPoints = () =>
  state.locations.length ? state.locations : state.publicMap?.points || [];
// 预约位置：优先用预约时保存的坐标；升级前的定点预约没有坐标，退回到点位坐标。
export function spotOf(d) {
  if (hasSpot(d)) return { lat: Number(d.lat), lng: Number(d.lng) };
  const p = d.point_id ? knownPoints().find((p) => p.id === d.point_id) : null;
  return hasSpot(p) ? { lat: Number(p.lat), lng: Number(p.lng) } : null;
}
export const navButton = (spot, name, cls = "small ghost") =>
  hasSpot(spot)
    ? `<a class="btn ${cls}" href="${escape(navUrl(spot, name))}" target="_blank" rel="noopener">${icon("nav")} 导航</a>`
    : "";
const away = (spot) => {
  const meters = distance(myPosition(), spot);
  return meters === null
    ? ""
    : `<p class="spot-away">${icon("nav")}距你 ${distanceText(meters)} · ${walkText(meters)}</p>`;
};
const nearestFirst = (rows, spot = (x) => x) => {
  const here = myPosition();
  return here
    ? [...rows].sort(
        (a, b) =>
          (distance(here, spot(a)) ?? 1e12) - (distance(here, spot(b)) ?? 1e12),
      )
    : rows;
};
const pointFacts = (p) =>
  `<p>${icon("pin")}${escape(p.location)}</p><p>${icon("clock")}${escape(p.hours)}</p><p>${icon("box")}接收：${p.categories.map(escape).join("、")}</p>`;
const pointCard = (p, extra = "") =>
  `<span class="row-id">${escape(p.campus)}</span><h3>${escape(p.name)}</h3>${pointFacts(p)}<div class="record-actions">${extra}${navButton(p, p.name)}</div>`;
export const pointMarker = (p, extra = {}) => ({
  key: "p" + p.id,
  lat: p.lat,
  lng: p.lng,
  kind: "point",
  dim: p.enabled === 0,
  label: p.name,
  ...extra,
});
const spotRow = ({ key, mark, markClass = "", head = "", title, lines = "", actions = "" }) =>
  `<li class="spot" data-action="map-focus" data-id="${key}"><span class="spot-mark ${markClass}">${mark}</span><div class="spot-body"><div class="row-top">${head}</div><h3>${title}</h3>${lines}</div>${actions ? `<div class="record-actions">${actions}</div>` : ""}</li>`;
const spotGroup = (heading, note, rows, emptyText = "") =>
  rows.length || emptyText
    ? `<section class="spot-group"><h2>${heading}${note ? `<small>${note}</small>` : ""}</h2>${rows.length ? `<ul class="spot-list">${rows.join("")}</ul>` : `<p class="spot-empty">${emptyText}</p>`}</section>`
    : "";
const campusChips = (names, current, counts = {}) =>
  `<div class="chip-row filters" role="group" aria-label="校区">${names
    .map(
      (name) =>
        `<button type="button" class="btn chip ${current === name ? "active" : ""}" data-action="map-campus" data-id="${escape(name)}" aria-pressed="${current === name}">${escape(name)}${counts[name] ? `<small>${counts[name]}</small>` : ""}</button>`,
    )
    .join("")}</div>`;
function mapCampus(names) {
  if (!names.includes(state.mapCampus))
    state.mapCampus = names.includes(state.boot?.user.campus)
      ? state.boot.user.campus
      : names[0];
  return state.mapCampus;
}
const taskLines = (d, spot) =>
  `<p>${icon("clock")}${when(d.appointment)}</p><p>${icon("pin")}${escape(d.point_name || d.location)}</p>${spot ? away(spot) : d.method === "上门回收" ? `<p class="row-flag">${icon("alert")}提交者没有在地图上标记位置</p>` : ""}`;
const taskCard = (d, spot, extra = "") =>
  `<span class="row-id">#JX${pad(d.id)} · ${escape(d.method)}</span><h3>${escape(d.title)}</h3><p>${icon("clock")}${when(d.appointment)}</p><p>${icon("pin")}${escape(d.point_name || d.location)}</p><div class="record-actions">${extra}${button("查看详情", "donation-detail", d.id, "small primary")}${navButton(spot, d.point_name || d.location)}</div>`;
// 按角色整理某个校区要放到地图上的内容：标记、走访路线和旁边的列表。
function mapContent(campus) {
  const r = me().role,
    here = (x) => x.campus === campus,
    byTime = (a, b) =>
      String(a.appointment).localeCompare(String(b.appointment)),
    markers = [],
    groups = [],
    route = [];
  const points = nearestFirst(
    state.locations.filter((p) => here(p) && (r !== "member" || p.enabled)),
  );
  const tasks = state.donations
    .filter((d) => here(d) && d.method && liveStatuses.includes(d.status))
    .sort(byTime);
  const door = tasks.filter((d) => d.method === "上门回收"),
    fixed = tasks.filter((d) => d.method === "定点回收");
  const waiting = (p) => fixed.filter((d) => d.point_id === p.id).length;
  const pointRow = (p, actions) =>
    spotRow({
      key: "p" + p.id,
      mark: icon("pin"),
      markClass: p.enabled === 0 ? "dim" : "",
      head: `<span class="row-id">${escape(p.campus)}</span>${p.enabled === 0 ? `<span class="badge gray">已停用</span>` : r !== "member" && waiting(p) ? `<span class="badge">${waiting(p)} 件待接收</span>` : ""}`,
      title: escape(p.name),
      lines: `${pointFacts(p)}${hasSpot(p) ? away(p) : `<p class="row-flag">${icon("alert")}还没有在地图上标记位置</p>`}`,
      actions: `${actions}${navButton(p, p.name)}`,
    });
  const addPoints = (actions) => {
    for (const p of points)
      if (hasSpot(p))
        markers.push(
          pointMarker(p, {
            label: r !== "member" && waiting(p) ? `${p.name} · ${waiting(p)} 件待接收` : p.name,
            card: pointCard(p, actions(p)),
          }),
        );
  };
  const taskRow = (d, mark, markClass, actions) => {
    const spot = spotOf(d);
    return spotRow({
      key: "d" + d.id,
      mark,
      markClass,
      head: `<span class="row-id">#JX${pad(d.id)}${r !== "member" && d.donor_name ? " · " + escape(d.donor_name) : ""}</span>${badge(d.status)}`,
      title: escape(d.title),
      lines: taskLines(d, spot),
      actions: `${actions}${button("查看详情", "donation-detail", d.id, "small ghost")}${navButton(spot, d.point_name || d.location)}`,
    });
  };
  const addTask = (d, kind, text, extra = "") => {
    const spot = spotOf(d);
    if (spot)
      markers.push({
        key: "d" + d.id,
        ...spot,
        kind,
        text,
        label: d.title,
        card: taskCard(d, spot, extra),
      });
    return spot;
  };
  if (r === "member") {
    const book = (p) => button("预约投放到这里", "book-at-point", p.id, "small primary");
    for (const d of tasks) if (d.method === "上门回收") addTask(d, "mine", "约");
    groups.push(
      spotGroup(
        "我的预约",
        tasks.length ? `${tasks.length} 件` : "",
        tasks.map((d) => taskRow(d, "约", "task", "")),
      ),
      spotGroup(
        "固定投放点",
        myPosition() ? "按离你的距离排序" : "开放时间内随时投放",
        points.map((p) => pointRow(p, book(p))),
        "这个校区还没有开放的回收点，可以预约回收员上门。",
      ),
    );
    addPoints(book);
  } else if (r === "collector") {
    const mine = door.filter((d) => d.status !== "pending" && d.status !== "assignment_rejected");
    mine.forEach((d, i) => {
      const spot = addTask(d, "task", i + 1);
      if (spot && ["assigned", "accepted"].includes(d.status)) route.push(spot);
    });
    const staffed = points.filter((p) => p.staff_ids?.includes(me().id));
    groups.push(
      spotGroup(
        "上门任务",
        mine.length ? "编号按预约时间排列" : "",
        mine.map((d, i) => taskRow(d, i + 1, "task", "")),
        "这个校区目前没有分配给你的上门任务。",
      ),
      spotGroup(
        "到点投放",
        fixed.length ? `${fixed.length} 件待接收` : "",
        fixed.map((d) => taskRow(d, icon("box"), "", "")),
      ),
      spotGroup(
        "我负责的点位",
        "",
        staffed.map((p) => pointRow(p, "")),
      ),
    );
    addPoints(() => "");
  } else {
    const unassigned = door.filter((d) => ["pending", "assignment_rejected"].includes(d.status)),
      moving = door.filter((d) => !unassigned.includes(d));
    const assign = (d) => button("派单", "assign", d.id, "small primary");
    unassigned.forEach((d) => addTask(d, "alert", "派", assign(d)));
    moving.forEach((d, i) => addTask(d, "task", i + 1));
    const edit = (p) => button("编辑点位", "edit-location", p.id, "small ghost");
    groups.push(
      spotGroup(
        "等待派单",
        unassigned.length ? `${unassigned.length} 单` : "",
        unassigned.map((d) => taskRow(d, "派", "alert", assign(d))),
        "这个校区没有等待派单的上门预约。",
      ),
      spotGroup(
        "进行中的上门任务",
        "",
        moving.map((d, i) => taskRow(d, i + 1, "task", "")),
      ),
      spotGroup(
        "回收点",
        fixed.length ? `${fixed.length} 件待接收` : "",
        points.map((p) => pointRow(p, edit(p))),
        "这个校区还没有回收点。",
      ),
    );
    addPoints(edit);
  }
  return { markers, route, groups, tasks, points };
}
const mapCounts = () => {
  const r = me().role,
    counts = {};
  for (const campus of state.boot.campuses)
    counts[campus] =
      r === "member"
        ? state.locations.filter((p) => p.campus === campus && p.enabled).length
        : state.donations.filter(
            (d) => d.campus === campus && d.method && liveStatuses.includes(d.status),
          ).length;
  return counts;
};
function mapView() {
  const r = me().role,
    campus = mapCampus(state.boot.campuses),
    { markers, route, groups } = mapContent(campus);
  const desc =
      r === "member"
        ? "找到最近的固定投放点，也能看到自己预约的上门位置。"
        : r === "collector"
          ? "分配给你的上门任务、到点投放和负责的点位都在这张图上。"
          : "各校区的回收点、等待派单和进行中的上门预约。",
    action =
      r === "member"
        ? button(`${icon("plus")} 捐出旧物`, "new-donation", "", "primary")
        : r === "school"
          ? button(`${icon("plus")} 新增回收点`, "edit-location", "", "primary")
          : "";
  return `<div class="map-head"><div><h1>校园地图</h1><p>${desc}</p></div>${action}</div>${campusChips(state.boot.campuses, campus, mapCounts())}<div class="map-page"><div class="spot-column">${groups.join("")}<p class="map-tip">${icon("locate")}点地图右上角的定位按钮，可以显示你的位置${r === "member" ? "并按距离排序" : ""}。${r === "collector" ? "虚线是按预约时间的走访顺序。" : ""}</p></div>${mapSlot("main", {
    markers,
    route,
    campus,
    viewKey: campus,
    wheel: true,
    label: "校园地图",
    onLocate: () => state.render(),
  })}</div>`;
}
// 概览页底部的小地图，点“打开校园地图”进入完整页面。
function overviewMap() {
  const r = me().role;
  if (!["member", "collector", "school"].includes(r)) return "";
  const campus = mapCampus(state.boot.campuses),
    { markers, route, tasks, points } = mapContent(campus);
  const rows =
    r === "member"
      ? points.slice(0, 3).map((p) =>
          spotRow({
            key: "p" + p.id,
            mark: icon("pin"),
            head: `<span class="row-id">${escape(p.hours)}</span>`,
            title: escape(p.name),
            lines: `<p>${icon("pin")}${escape(p.location)}</p>${away(p)}`,
          }),
        )
      : tasks.slice(0, 3).map((d) =>
          spotRow({
            key: "d" + d.id,
            mark: icon(d.method === "上门回收" ? "truck" : "box"),
            markClass: ["pending", "assignment_rejected"].includes(d.status) ? "alert" : "task",
            head: `<span class="row-id">#JX${pad(d.id)}</span>${badge(d.status)}`,
            title: escape(d.title),
            lines: `<p>${icon("clock")}${when(d.appointment)}</p><p>${icon("pin")}${escape(d.point_name || d.location)}</p>`,
          }),
        );
  return `<section class="block">${sectionHead(
    r === "member" ? "附近的回收点" : r === "collector" ? "任务地图" : "校园回收地图",
    r === "member"
      ? "送到点位不用等派单，开放时间内随时投放。"
      : r === "collector"
        ? "按预约时间编号，虚线是走访顺序。"
        : "回收点和等待安排的上门预约。",
    more("#map", "打开校园地图"),
  )}<div class="map-band"><div>${campusChips(state.boot.campuses, campus, mapCounts())}${rows.length ? `<ul class="spot-list">${rows.join("")}</ul>` : `<p class="spot-empty">${r === "member" ? "这个校区还没有开放的回收点。" : "这个校区目前没有进行中的预约。"}</p>`}</div>${mapSlot(
    "main",
    { markers, route, campus, viewKey: campus, label: "校园地图", onLocate: () => state.render() },
    "quiet",
  )}</div></section>`;
}
function landingMap() {
  const points = (state.publicMap?.points || []).filter(hasSpot);
  if (!points.length) return "";
  const names = [...new Set(points.map((p) => p.campus))],
    campus = mapCampus(names),
    shown = points.filter((p) => p.campus === campus),
    book = button("登录后预约投放", "open-login", "", "small primary");
  return `<section class="wrap block landing-map" id="map">${sectionHead("回收点，就在你常走的路上", "送到就近的固定投放点，或者预约回收员上门来取。")}<div class="map-band"><div>${names.length > 1 ? campusChips(names, campus) : ""}<ul class="spot-list">${shown
    .map((p) =>
      spotRow({
        key: "p" + p.id,
        mark: icon("pin"),
        head: `<span class="row-id">${escape(p.hours)}</span>`,
        title: escape(p.name),
        lines: `<p>${icon("pin")}${escape(p.location)}</p><p>${icon("box")}接收：${p.categories.map(escape).join("、")}</p>${away(p)}`,
      }),
    )
    .join("")}</ul><p class="map-tip">${icon("locate")}点地图右上角的定位按钮，可以看到离你最近的点位。</p></div>${mapSlot("landing", {
    markers: shown.map((p) => pointMarker(p, { card: pointCard(p, book) })),
    campus,
    viewKey: campus,
    label: "回收点地图",
    onLocate: () => state.render(),
  })}</div></section>`;
}

/* ================= handover issues ================= */
function issuesView() {
  return `${pageHead({
    heading: "交接异常",
    desc: "存在异常时不能继续确认或分类，由学校核实后决定继续办理还是终止任务。",
  })}${
    state.issues.length
      ? `<div class="card-grid">${state.issues.map((h) => `<article class="info-card"><div class="row-top"><span class="row-id">提交单 #JX${pad(h.donation_id)} · ${escape(h.reporter || "")}</span>${badge(h.status, "issue")}</div><h3>${escape(h.title)}</h3><p>${escape(h.content)}</p>${gallery(h.photos)}${h.response ? `<p class="notice">${h.decision === "continue" ? "继续办理" : "终止任务"}：${escape(h.response)}</p>` : ""}<div class="record-actions">${button("查看原单", "donation-detail", h.donation_id, "small ghost")}${h.status === "open" && me().role === "school" ? button("核实与决定", "resolve-issue", h.id, "small primary") : ""}</div></article>`).join("")}</div>`
      : empty("没有交接异常", "回收员登记异常后会显示在这里。")
  }`;
}

/* ================= reports ================= */
function bars(rows, labelOf, valueOf, noteOf) {
  const max = Math.max(1, ...rows.map((r) => Number(valueOf(r)) || 0));
  return `<ul class="bars">${rows.map((r) => `<li><span class="bar-label">${labelOf(r)}</span><progress max="${max}" value="${Number(valueOf(r)) || 0}"></progress><b>${noteOf(r)}</b></li>`).join("")}</ul>`;
}
function reportsView() {
  const s = state.stats;
  if (!s) return empty("统计暂时不可用", "请稍后刷新。");
  const records = s.records || [];
  return `${pageHead({
    heading: "数据统计",
    desc: "按时间与机构查询来源，区分交接、审核处理和实际领取。",
    action: button(`${icon("download")} 导出 CSV`, "export", "", "ghost large"),
    image: scene("laptop"),
  })}<form id="report-filter" class="filter-form">${field("开始时间", "from", "datetime-local", state.reportFilter?.from || "", "", false)}${field("结束时间", "to", "datetime-local", state.reportFilter?.to || "", "", false)}${selectField("合作机构", "institutionId", [["", "全部机构"], ...state.institutions.map((i) => [i.id, i.name])], state.reportFilter?.institutionId, false)}<button class="btn primary" type="submit">查询统计</button></form><section class="impact">${statTile(
    "筛选内提交 / 预约",
    s.donations.reduce((n, r) => n + r.count, 0),
    "单",
    "calendar",
  )}${statTile(
    "筛选内已交接",
    s.categories.reduce((n, r) => n + Number(r.quantity), 0),
    "件",
    "box",
  )}${statTile(
    "机构审核处理完成",
    s.routes.reduce((n, r) => n + Number(r.quantity), 0),
    "件",
    "leaf",
  )}${statTile("实际领取总数", state.boot.summary.claims, "件", "heart")}</section><section class="block ${s.overdueBatches.length ? "overdue" : ""}">${sectionHead(`全校超期批次（${s.overdueBatches.length}）`, `从机构确认接收实物开始计算，超过 ${state.boot.settings.complaintDays} 天仍未完成处理的批次。`)}${
    s.overdueBatches.length
      ? `<div class="table-wrap"><table><thead><tr><th>批次</th><th>机构</th><th>确认接收</th><th>已停留</th><th>进度</th><th></th></tr></thead><tbody>${s.overdueBatches
          .map(
            (b) =>
              `<tr><td><strong>#PC${pad(b.id)} ${escape(b.title)}</strong></td><td>${escape(b.institution_name || "—")}</td><td>${date(b.received_at)}</td><td><span class="badge red">${b.elapsedDays} 天</span></td><td>${b.result_status === "pending" ? "待学校审核" : b.result_status === "rejected" ? "已驳回，待机构重提" : "待处理完成"}</td><td class="cell-actions">${button("查看批次", "batch-actions", b.id, "small ghost")}</td></tr>`,
          )
          .join("")}</tbody></table></div>`
      : '<p class="quiet-line">没有超期批次。</p>'
  }</section><div class="report-grid"><section class="panel"><h3>筛选范围内的交接分类</h3>${s.categories.length ? bars(s.categories, (r) => escape(r.category), (r) => r.quantity, (r) => `${r.quantity} 件 · ${num(r.weight)} kg`) : '<p class="quiet-line">暂无记录。</p>'}</section><section class="panel"><h3>已审核的机构处理去向</h3>${s.routes.length ? bars(s.routes, (r) => escape(r.route), (r) => r.quantity, (r) => `${r.quantity} 件 · ${r.count} 批`) : '<p class="quiet-line">暂无已审核结果。</p>'}</section><section class="panel"><h3>筛选内旧物状态</h3>${s.donations.length ? `<ul class="summary">${s.donations.map((r) => `<li>${badge(r.status)}<b>${r.count} 单</b></li>`).join("")}</ul>` : '<p class="quiet-line">暂无记录。</p>'}</section><section class="panel"><h3>领取记录</h3>${s.claims.length ? `<ul class="summary">${s.claims.map((r) => `<li>${badge(r.status)}<b>${r.quantity} 件 · ${r.count} 单</b></li>`).join("")}</ul>` : '<p class="quiet-line">暂无领取。</p>'}</section></div><section class="block">${sectionHead(`筛选范围内的回收记录（${records.length}）`)}${
    records.length
      ? `<div class="table-wrap"><table><thead><tr><th>旧物</th><th>预约与安排</th><th>数量</th><th>状态</th><th></th></tr></thead><tbody>${records.map((d) => `<tr><td><strong>${escape(d.title) || "未命名草稿"}</strong><small>#JX${pad(d.id)} · ${escape(d.category)}</small></td><td>${d.appointment ? when(d.appointment) : "尚未预约"}<small>${escape(d.method)} ${escape(d.campus)} ${escape(d.location)}</small></td><td>${d.actual_quantity ?? d.quantity} 件${d.weight ? `<small>${num(d.weight)} kg</small>` : ""}</td><td>${badge(d.status)}</td><td class="cell-actions">${button("详情", "donation-detail", d.id, "small ghost")}</td></tr>`).join("")}</tbody></table></div>`
      : '<p class="quiet-line">筛选范围内没有回收记录。</p>'
  }</section><p class="muted">${date(s.generatedAt)} 生成。处理与领取总览包含全部记录，来源分类及回收记录按上方筛选。</p>`;
}

/* ================= institutions ================= */
function institutionsView() {
  return `${pageHead({
    heading: "机构合作",
    desc: "维护联系人、接收类别和资格，控制合作启停。历史记录始终保留。",
    image: scene("hands"),
  })}${
    state.institutions.length
      ? `<div class="card-grid">${state.institutions.map((i) => `<article class="info-card"><div class="org-head"><span class="avatar">${escape(i.name.slice(0, 1))}</span><div><h3>${escape(i.name)}</h3><span class="row-id">机构账号 ${escape(i.username)}</span></div><span class="badge ${i.approved && i.active ? "green" : "amber"}">${i.approved && i.active ? "合作有效" : !i.approved ? "资格待核实" : "合作已暂停"}</span></div><p>${icon("user")}${escape(i.contact) || "未填写联系人"}</p><p class="place-accepts">接收：${i.categories.length ? i.categories.map(escape).join("、") : "尚未设置"}</p><p class="notice">资格依据：${escape(i.qualification)}</p>${gallery(i.proofs)}<div class="record-actions">${button("维护合作资料", "edit-institution", i.id, "small primary")}</div></article>`).join("")}</div>`
      : empty("还没有机构账号", "由系统管理员建立机构账号后，在这里核实合作资格。", "", scene("hands"))
  }`;
}

/* ================= settings ================= */
function settingsView() {
  const c = state.boot.settings;
  return `${pageHead({
    heading: "积分与规则",
    desc: "分类完成时读取当时生效的规则。保存会生成新版本，不会重算已发放的积分。",
    image: scene("planner"),
  })}<form id="settings-form" class="settings"><section class="panel"><h3>时限</h3><div class="form-grid">${field("领取预约有效小时", "reservationHours", "number", c.reservationHours, 'min="1" max="720"')}${field("未处理提醒天数", "complaintDays", "number", c.complaintDays, 'min="1" max="30"')}</div></section><section class="panel"><h3>类别积分规则 · 当前版本 v${c.pointRuleVersion}</h3><div class="rule-editor">${c.rules
    .map(
      (r, index) =>
        `<div class="rule-row" data-rule="${escape(r.category)}"><span class="rule-name"><img src="${categoryImage(r.category, 0)}" alt="">${escape(r.category)}</span>${selectField(
          "计分依据",
          "basis_" + index,
          [
            ["quantity", "按件数"],
            ["weight", "按重量 kg"],
          ],
          r.basis,
        )}${field("每单位积分", "rate_" + index, "number", r.rate, 'min="0" max="10000" step="0.001"')}</div>`,
    )
    .join(
      "",
    )}</div><p class="notice">按实际数量或重量乘单价后向下取整。此数值和取整约定仍需学校与甲方确认。已生成预约的截止时间保持不变。</p></section><div class="form-error" role="alert"></div><button class="btn primary large" type="submit">保存为新版本规则</button></form>`;
}

/* ================= accounts & audit ================= */
function accountTable(rows) {
  return `<div class="table-wrap"><table><thead><tr><th>姓名 / 机构</th><th>账号</th><th>身份</th><th>状态</th><th></th></tr></thead><tbody>${rows.map((u) => `<tr><td><div class="cell-item"><span class="avatar small">${escape(u.name.slice(0, 1))}</span><span><strong>${escape(u.name)}</strong><small>${escape(u.campus)}</small></span></div></td><td>${escape(u.username)}</td><td><span class="chip role-${u.role}">${roles[u.role]}</span></td><td><span class="badge ${u.enabled ? "green" : "gray"}">${u.enabled ? "启用" : "停用"}</span></td><td class="cell-actions">${u.id === me().id ? '<span class="muted">当前账号</span>' : button("编辑权限", "edit-account", u.id, "small ghost")}</td></tr>`).join("")}</tbody></table></div>`;
}
function accountsView() {
  return `${pageHead({
    heading: "账号与权限",
    desc: "停用后禁止登录与继续办理业务，既有记录仍保留。",
    action: button(`${icon("plus")} 新建账号`, "new-account", "", "primary large"),
  })}${accountTable(state.users)}`;
}
// 注册核验：学校核对姓名、学号/工号和校园邮箱后决定是否开通。
function registrationsView() {
  const rows = state.registrations;
  return `${pageHead({
    heading: "注册核验",
    desc: "自助注册的账号要先在这里核对身份。通过后对方才能登录；不通过需要写明原因，对方登录时会看到。",
    image: scene("planner"),
  })}${
    rows.length
      ? `<div class="card-grid">${rows
          .map((u) => {
            const prefix = String(u.email || "").split("@")[0].toUpperCase(),
              match = prefix && prefix === String(u.student_id || "").toUpperCase();
            return `<article class="info-card signup"><div class="org-head"><span class="avatar">${escape(u.name.slice(0, 1))}</span><div><h3>${escape(u.name)}</h3><span class="row-id">账号 ${escape(u.username)} · ${escape(u.campus)}</span></div><span class="badge">待核验</span></div><dl class="signup-facts"><div><dt>学号 / 工号</dt><dd>${escape(u.student_id || "—")}</dd></div><div><dt>校园邮箱</dt><dd>${escape(u.email || "—")}</dd></div><div><dt>申请时间</dt><dd>${when(u.created_at)}</dd></div></dl><p class="signup-hint ${match ? "good" : ""}">${icon(match ? "check" : "alert")}${match ? "邮箱前缀与学号一致" : "邮箱前缀与学号/工号不同（教职工邮箱常见），请另行核对"}</p><div class="record-actions">${button("核验通过", "approve-registration", u.id, "small primary")}${button("不通过", "reject-registration", u.id, "small ghost")}</div></article>`;
          })
          .join("")}</div>`
      : empty("没有待核验的注册申请", "有人提交注册申请后会出现在这里。", "", scene("planner"))
  }`;
}
const entityNames = {
  donation: "提交单",
  batch: "批次",
  listing: "公益物品",
  reservation: "领取预约",
  complaint: "投诉",
  user: "账号",
  file: "附件",
  location: "回收点",
  institution: "机构",
  settings: "规则设置",
  activity: "活动记录",
};
function auditView() {
  return `${pageHead({
    heading: "操作日志",
    desc: "记录登录退出、权限变化和业务操作的时间、操作人、内容与结果。显示最近 200 条。",
  })}${
    state.audit.length
      ? `<div class="table-wrap"><table class="audit"><thead><tr><th>时间</th><th>操作人</th><th>对象</th><th>动作</th><th>结果与说明</th></tr></thead><tbody>${state.audit.map((e) => `<tr><td>${date(e.created_at)}</td><td>${escape(e.actor || "系统 / 未登录")}</td><td>${entityNames[e.entity] || escape(e.entity)}${e.entity_id ? ` #${e.entity_id}` : ""}</td><td>${escape(actions[e.action] || e.action)}</td><td class="audit-detail">${e.outcome === "failure" ? '<span class="badge red">失败</span> ' : ""}${escape(e.detail)}</td></tr>`).join("")}</tbody></table></div>`
      : empty("还没有操作记录")
  }`;
}
