import {
  state,
  $,
  api,
  icon,
  escape,
  roles,
  statuses,
  actions,
  date,
  when,
  timelineDetail,
  processTimeForMinute,
  num,
  button,
  badge,
  statusLabel,
  picture,
  scene,
  field,
  selectField,
  textarea,
  upload,
  check,
  checkGroup,
  gallery,
  attachmentUrl,
  localDate,
  showDialog,
  showPanel,
  closeDialog,
  mutation,
  confirmAction,
  toast,
} from "./core.js";
import {
  authPanel,
  progress,
  spotOf,
  navButton,
  pointMarker,
} from "./views.js";
import { mapSlot, mapOf, hasSpot, distance, mapConfig } from "./map.js";
import {
  tripPanel,
  tripActive,
  watchTrip,
  syncSharing,
  stopSharing,
  currentSpot,
  simulateTrip,
} from "./track.js";
const user = () => state.boot.user;
const pad = (id) => String(id).padStart(4, "0");
const stockStates = {
  in_stock: "仍在库",
  donated: "已对外捐出",
  repairing: "维修未完成",
  recycled: "已材料回收",
};
function showAuth(mode = state.authMode) {
  state.authMode = mode;
  showPanel(authPanel(), "auth-dialog");
  $("#auth-form")?.elements[mode === "register" ? "name" : "username"]?.focus();
}
const donation = (id) => state.donations.find((d) => d.id === Number(id));
const batch = (id) => state.batches.find((b) => b.id === Number(id));
const listing = (id) => state.listings.find((l) => l.id === Number(id));
const categories = () => state.boot.categories;
const staff = () => state.boot.collectors || [];
function tomorrow() {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  d.setHours(10, 0, 0, 0);
  return localDate(d);
}
// 已保存的附件显示在选择框下面，可以逐个移除；重新选择文件则整体替换。
function keptFiles(name) {
  const items = state.existingFiles?.[name] || [];
  if (!items.length)
    return state.removedFiles?.[name]
      ? `<p class="kept-note">已移除原有附件，保存后生效。</p>`
      : "";
  return `<div class="kept-files">${items
    .map((item, index) => {
      const url = attachmentUrl(item);
      return `<span class="kept-file">${url.endsWith("#pdf") ? `<span class="kept-pdf">${icon("download")}PDF</span>` : `<img src="${escape(url)}" alt="已保存的附件 ${index + 1}">`}<button type="button" class="kept-remove" data-action="remove-file" data-id="${name}|${index}" aria-label="移除第 ${index + 1} 个已保存的附件">${icon("close")}</button></span>`;
    })
    .join("")}</div><p class="kept-note">已保存 ${items.length} 个。点 × 可以移除，重新选择文件会整体替换。</p>`;
}
function showKept(name) {
  const preview = document.querySelector(`#dialog [data-preview="${name}"]`);
  if (preview) preview.innerHTML = keptFiles(name);
}
function presetFiles(values) {
  state.existingFiles = Object.fromEntries(
    Object.entries(values).map(([name, items]) => [name, [...items]]),
  );
  state.removedFiles = {};
  for (const name of Object.keys(values)) showKept(name);
}
function donationForm(d) {
  const draft = !!d;
  showDialog(
    draft ? "继续填写旧物草稿" : "给旧物，一个新的去处",
    `<p class="dialog-intro">填好旧物信息，下一步就能预约回收。照片可选；没填完可以先存草稿。</p><div class="form-grid">${field("物品名称", "title", "text", d?.title || "", 'maxlength="80"')}${selectField("物品类别", "category", categories(), d?.category)}${field("预计数量（件）", "quantity", "number", d ? d.quantity || "" : 1, 'min="1" max="500" step="1" inputmode="numeric"')}${selectField("处理偏好", "preference", ["优先共享", "优先捐赠", "接受合理调配"], d?.preference)}</div>${textarea("物品说明", "description", "成色、功能和需要说明的情况", d?.description || "")}${d ? `<input type="hidden" name="baseRevision" value="${d.revision ?? ""}">` : ""}${upload("旧物照片（选填，单订单与交接照片合计最多 5 张）", "photos", false)}${selectField("所在校区", "campus", state.boot.campuses, d?.campus || user().campus)}<button class="btn secondary" type="submit" name="intent" value="draft" formnovalidate>保存草稿</button>`,
    async (input) => {
      // 存草稿不走浏览器校验，数量在这里先拦一次：只收 1–500 的整数。
      const count = String(input.quantity ?? "").trim();
      if (count && !(/^\d+$/.test(count) && +count >= 1 && +count <= 500))
        throw new Error("数量须为 1–500 的整数，不能填小数");
      const saved = await api(
        d
          ? `/donations/${d.id}/${input.draft ? "save" : "submit"}`
          : "/donations",
        "POST",
        input,
      );
      closeDialog();
      await state.refresh();
      state.render();
      if (input.draft) return toast("草稿已保存");
      // 提交后直接接着预约，不用再回列表里找。
      toast("旧物信息已提交，接着约个回收时间");
      appointmentForm(donation(saved.id) || saved);
    },
  );
  presetFiles({ photos: d?.photos || [] });
}
const hiddenSpot = (o) =>
  `<input type="hidden" name="lat" value="${hasSpot(o) ? Number(o.lat) : ""}"><input type="hidden" name="lng" value="${hasSpot(o) ? Number(o.lng) : ""}">`;
// 标好位置以后：把校区切到最近的那个，并按坐标查地名填进地址栏。
// 用户自己写过的地址不覆盖。
async function describeSpot(name, fill, spot, how) {
  const form = document.querySelector(`[data-map="${name}"]`)?.closest("form");
  if (!form) return;
  const campus = form.elements.campus;
  if (campus) {
    const [nearest, meters] = Object.entries(mapConfig().campuses)
      .map(([label, [lat, lng]]) => [label, distance(spot, { lat, lng })])
      .sort((a, b) => a[1] - b[1])[0] || [];
    if (nearest && meters < 6000) campus.value = nearest;
  }
  const field = fill ? form.elements[fill] : null;
  if (how === "search" || !field || !state.boot.map?.search) return;
  if (field.value && field.value !== field.dataset.auto) return;
  try {
    const { items } = await api(`/places?lat=${spot.lat}&lng=${spot.lng}`);
    if (!items[0] || !field.isConnected) return;
    if (field.value && field.value !== field.dataset.auto) return;
    field.value = field.dataset.auto = items[0].name;
  } catch {
    /* 查不到地名不影响标点 */
  }
}
// 表单里的“在地图上标位置”：隐藏的 lat/lng 随点击、定位或搜索更新，可以不标。
// spec.fill 是要带入地名的输入框名称。
const pickField = (name, label, hint, value, spec = {}) =>
  `<div class="map-field"><span class="field-label">${label}</span><small>${hint}</small>${
    state.boot.map?.search
      ? `<div class="place-search"><input type="search" data-place-query="${name}" data-place-fill="${spec.fill || ""}" placeholder="搜索地址、楼栋或地点名称" aria-label="搜索地址或地点" maxlength="60"><button type="button" class="btn secondary small" data-action="place-search" data-id="${name}">${icon("search")} 搜索</button></div><ul class="place-results" data-place-results="${name}" hidden></ul>`
      : ""
  }${hiddenSpot(value)}${mapSlot(
    name,
    {
      pick: true,
      label,
      onPick: (spot, how) => describeSpot(name, spec.fill, spot, how),
      ...spec,
    },
    "in-form quiet",
  )}</div>`;
// 详情里的位置小地图，带导航入口。
const placeMap = (name, spot, title, kind = "point") =>
  hasSpot(spot)
    ? `<div class="detail-map">${mapSlot(name, { markers: [{ ...spot, kind, label: title }], center: spot, zoom: 17, label: title + "的位置" }, "mini")}<p class="map-caption"><span>${icon("pin")}${escape(title)}</span>${navButton(spot, title)}</p></div>`
    : "";
function appointmentForm(d, changing = false) {
  const pointList = state.locations.filter(
    (p) => p.enabled && p.categories.includes(d.category),
  );
  const fixed = d.method === "定点回收";
  showDialog(
    changing ? "申请修改回收安排" : "预约旧物回收",
    `<p class="dialog-intro">${changing ? "已接单的改约需要另一方同意；确认前原安排继续有效。" : "上门回收由学校派单，固定投放由所选点位接收。"}</p><div class="form-grid">${selectField("回收方式", "method", ["上门回收", "定点回收"], d.method || "上门回收")}${selectField("所在校区", "campus", state.boot.campuses, d.campus)}${field("预约时间", "appointment", "datetime-local", d.appointment ? localDate(d.appointment) : tomorrow())}${field("联系方式（手机或微信）", "contact", "text", d.contact || user().contact || state.donations.find((other) => other.contact)?.contact || "", 'maxlength="100"')}</div><div data-home>${field("上门地点", "location", "text", fixed ? "" : d.location || "", 'maxlength="200" placeholder="楼栋、房间号或见面的位置"')}${pickField("book-home", "上门位置", "会自动定位到你现在的位置；也可以搜索地址，或在地图上点一下改到别处。", fixed ? null : d, { campus: d.campus, fill: "location", autoLocate: true, pickHint: "点一下地图，可以改位置", pickLabel: "上门位置" })}</div><div data-point>${selectField(
      "固定投放点",
      "pointId",
      pointList.map((p) => [p.id, `${p.name} · ${p.campus} · ${p.hours}`]),
      d.point_id,
    )}${
      pointList.some(hasSpot)
        ? `<div class="map-field"><span class="field-label">点位地图</span><small>点地图上的标记也可以选择投放点。</small>${mapSlot(
            "book-point",
            {
              markers: pointList.map((p) =>
                pointMarker(p, {
                  key: String(p.id),
                  select: { name: "pointId", value: String(p.id) },
                }),
              ),
              campus: d.campus,
              followCampus: "campus",
              selected: d.point_id ? String(d.point_id) : String(pointList[0]?.id),
              fit: false,
              center: pointList.find((p) => p.id === d.point_id && hasSpot(p)) || pointList.find((p) => p.campus === d.campus && hasSpot(p)),
              zoom: 16,
              label: "固定投放点地图",
            },
            "in-form",
          )}</div>`
        : ""
    }</div>${changing ? textarea("改约理由", "reason", "请说明时间、地点或方式变化的原因") : ""}`,
    (input) =>
      mutation(
        `/donations/${d.id}/${changing ? "reschedule" : "book"}`,
        input,
        changing ? "改约申请已保存，双方同意后生效" : "回收预约已生成",
      ),
  );
  state.updateConditional?.();
}
export async function donationDetail(id) {
  const [d, timeline] = await Promise.all([
    api(`/donations/${id}`),
    api(`/donations/${id}/timeline`),
  ]);
  const index = state.donations.findIndex((item) => item.id === d.id);
  if (index < 0) state.donations.push(d);
  else state.donations[index] = d;
  const can = (action) => d.available_actions.includes(action);
  const controls = [
    ["save", "继续草稿", "edit-draft", "primary"],
    ["delete", "删除草稿", "delete-draft", "danger"],
    ["book", "预约回收", "book", "primary"],
    [
      "reschedule",
      user().role === "collector" ? "提出改约" : "申请改约",
      "reschedule",
    ],
    ["cancel", "取消预约", "cancel-donation"],
    ["photos", "调整旧物照片", "donation-photos", "text"],
    ["confirm", "核对无误，确认交接", "confirm-handover", "primary"],
    ["dispute", "有异议，退回修改", "dispute"],
    ["claim", "接受上门任务", "claim", "primary"],
    ["decline", "拒单并说明", "decline"],
    ["depart", "出发前往", "depart", "primary"],
    ["arrive", "我已到达", "arrive", "primary"],
    ["handover", "登记实物交接", "handover", can("depart") || can("arrive") ? "secondary" : "primary"],
    ["classify", "初步分类并计分", "classify", "primary"],
    ["issue", "登记交接异常", "donation-issue"],
    ["assign", "安排 / 重派人员", "assign", "primary"],
    ["void", "核实撤销记录", "void-donation", "danger"],
  ]
    .filter(([action]) => can(action))
    .map(([, label, handler, style]) => button(label, handler, id, style))
    .join("");
  const complaint =
    user().role === "member" && d.status !== "draft"
      ? button("关联投诉", "new-complaint", `donation:${id}`, "text")
      : "";
  const facts = [
    [
      "预约方式与时间",
      d.method ? `${escape(d.method)} · ${when(d.appointment)}` : "尚未预约",
    ],
    ["交接地点", d.method ? `${escape(d.campus)} · ${escape(d.location)}` : "—"],
    ["提交者联系信息", escape(d.contact) || "—"],
    [
      "回收工作人员",
      `${escape(d.collector_name) || "等待安排 / 到点办理"} ${escape(d.collector_contact)}`,
    ],
    [
      "实际 / 预计数量",
      `${d.actual_quantity ?? "—"} / ${d.quantity ? d.quantity + " 件" : "未填"}${d.weight ? `，${num(d.weight)} kg` : ""}`,
    ],
    [
      "初步分类与积分",
      d.classification
        ? `${escape(d.classification)} · ${d.reward_points} 分${d.rule_snapshot ? "（规则 v" + d.rule_snapshot.version + "）" : ""}`
        : "尚未分类，分类后发放积分",
    ],
  ];
  showDialog(
    "旧物回收详情",
    `<div class="detail-hero"><div class="detail-photo">${picture(d)}</div><div class="detail-summary"><p class="row-id">提交单 #JX${pad(d.id)} · ${escape(d.category) || "未选类别"}${d.donor_name && user().role !== "member" ? " · " + escape(d.donor_name) : ""}</p><h3>${escape(d.title) || "未命名草稿"}</h3>${badge(d.status)}${d.description ? `<p>${escape(d.description)}</p>` : ""}</div></div>${progress(d)}${tripPanel(d, user().role)}${d.photos?.length > 1 ? gallery(d.photos) : ""}<dl class="detail-grid">${facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join("")}</dl>${d.method && !tripActive(d) && !["cancelled", "voided", "terminated"].includes(d.status) ? placeMap("detail", spotOf(d), d.point_name || d.location, d.method === "定点回收" ? "point" : "task") : ""}${d.note ? `<p class="notice">${escape(d.note)}</p>` : ""}${d.open_issues ? `<p class="notice warn">${icon("alert")}交接异常等待学校核实，确认与分类已暂停。</p>` : ""}${d.status === "accepted" && d.change_id ? `<div class="response"><h4>改约待另一方确认</h4><p>原安排仍有效。申请改为：${escape(d.proposal.method)}，${when(d.proposal.appointment)}，${escape(d.proposal.location)}</p><p>${escape(d.change_reason)}</p>${can("decide-change") ? `<div class="record-actions">${button("同意新安排", "accept-change", d.id, "small primary")}${button("不同意，保留原安排", "reject-change", d.id, "small ghost")}</div>` : ""}</div>` : ""}${d.handover_photos?.length ? `<h4>交接照片</h4>${gallery(d.handover_photos)}` : ""}${d.batch_id ? `<p class="notice">${icon("truck")}关联批次 #PC${pad(d.batch_id)} · ${statusLabel(d.batch_status, "batch")} · ${escape(d.institution_name) || "等待机构认领"}</p>` : ""}${d.result ? `<div class="response"><h4>学校已审核的处理结果</h4><p>${escape(d.process_method)} · ${escape(d.result)}</p>${gallery(d.proofs)}</div>` : ""}<h4>操作履历</h4><ol class="timeline">${timeline.map((t) => `<li><strong>${escape(actions[t.action] || t.action)}</strong><small>${date(t.created_at)} · ${escape(t.actor)}</small>${t.detail ? `<p>${escape(timelineDetail(t))}</p>` : ""}</li>`).join("") || "<li>尚无后续操作。</li>"}</ol>${controls || complaint ? `<div class="dialog-actions wrap sticky">${controls}${complaint}</div>` : ""}`,
  );
  state.dialogRefresh = () => donationDetail(id);
  watchTrip(d);
}
function batchForm(b) {
  const candidates = state.donations.filter(
    (d) => d.status === "classified" && (!d.batch_id || d.batch_id === b?.id),
  );
  showDialog(
    b ? "纠正未认领批次" : "建立回收批次",
    `<p class="dialog-intro">仅选择已交接、已分类且方向相同的旧物；来源不得重复加入其他有效批次。</p>${field("批次名称", "title", "text", b?.title || "", 'maxlength="100"')}${selectField("处理方向", "route", state.boot.routes, b?.route || "公益")}<fieldset class="check-group batch-sources"><legend>来源清单</legend>${candidates.map((d) => `<label class="check-label" data-direction="${escape(d.route)}"><input type="checkbox" name="donationIds" value="${d.id}" ${b?.items.some((i) => i.id === d.id) ? "checked" : ""}>#${d.id} ${escape(d.title)} · ${d.actual_quantity} 件 · ${escape(d.classification)}</label>`).join("") || '<p class="muted">暂无已分类且未入批次的旧物。</p>'}</fieldset>${textarea("接收要求与说明", "requirements", "接收标准、转运安排及其他须知", b?.requirements || "")}`,
    (input) =>
      mutation(
        b ? `/batches/${b.id}/edit` : "/batches",
        input,
        b ? "批次清单已修正" : "批次草稿已建立，核对后请发布",
      ),
  );
  state.updateConditional?.();
}

const notificationTitles = {
  change_requested: "收到回收改约申请",
  change_accepted: "回收改约已同意，新安排生效",
  change_rejected: "回收改约未通过，原安排继续有效",
  cancelled: "回收预约已取消",
  departed: "回收员已出发，可查看实时位置",
  arrived: "回收员已到达约定地点",
  reassigned: "学校安排你完成这件旧物的分类",
};

async function showNotifications() {
  const { unread, items } = await api("/notifications");
  if (!state.boot) return;
  state.boot.unreadNotifications = unread;
  state.render();
  showDialog(
    "站内通知",
    `<p class="muted">${unread ? `${unread} 条未读` : "没有未读通知"}</p><ul class="notice-list">${
      items
        .map(
          (notice) =>
            `<li class="${notice.read_at ? "" : "unread"}"><span class="notice-dot" aria-hidden="true"></span><div><strong>${notificationTitles[notice.action] || "回收记录有更新"}</strong><p>${escape(notice.title || "旧物提交单")} · #JX${pad(notice.donation_id)}</p><small>${date(notice.created_at)} · ${notice.read_at ? "已读" : "未读"}</small></div>${button("打开原单", "open-notification", notice.id, "small ghost")}</li>`,
        )
        .join("") || '<li class="none">暂无通知。改约、取消等变动会在这里提醒你。</li>'
    }</ul>`,
  );
  state.dialogRefresh = showNotifications;
}
function processForm(b, supplement = false) {
  if (supplement) {
    showDialog(
      "补充处理证明并提交审核",
      `${textarea("补充核实说明", "note", "说明原证明需补充的内容")}${upload("完整证明照片或文件", "proofs", true, true)}<p class="notice">会生成新修订，仍需学校审核。原审核结果保留，不会重复计分。</p>`,
      (input) =>
        mutation(`/batches/${b.id}/supplement`, input, "补充修订已提交审核"),
    );
    return;
  }
  const latest = b.result_status === "rejected" ? b : null;
  showDialog(
    "登记处理进展与结果",
    `<p class="dialog-intro">处理说明和证明经学校审核后才会展示给师生。退回修改会保存旧修订。</p><div class="form-grid">${selectField(
      "处理进展",
      "progress",
      [
        ["processing", "处理中"],
        ["completed", "处理完成"],
      ],
      latest?.progress || "completed",
    )}${selectField("实际处理方式", "method", ["共享", "捐赠", "维修", "材料回收"], latest?.process_method)}${field("本次处理数量", "quantity", "number", latest?.processed_quantity || b.quantity, `min="1" max="${b.quantity}"`)}${field("实际处理时间", "processTime", "datetime-local", localDate(new Date()))}${selectField(
      "当前实物状态",
      "stockState",
      [
        ["in_stock", "仍在库"],
        ["donated", "已对外捐出"],
        ["repairing", "维修未完成"],
        ["recycled", "已材料回收"],
      ],
      latest?.stock_state,
    )}${field("仍在库且可用数量", "inventoryQuantity", "number", latest?.inventory_quantity ?? b.quantity, `min="0" max="${b.quantity}"`)}</div>${check("物品可正常使用", "usable", latest ? !!latest.usable : true)}${textarea("处理情况与数量差异说明", "result", "具体处理内容、数量、去向与核实依据", latest?.result || "")}${gallery(latest?.proofs)}${upload("照片或证明文件", "proofs", !latest, true)}`,
    (input) =>
      mutation(
        `/batches/${b.id}/process`,
        { ...input, processTime: processTimeForMinute(input.processTime, b.received_at) },
        "处理修订已提交学校审核",
      ),
  );
  presetFiles({ proofs: latest?.proofs || [] });
}
async function batchActions(id) {
  const b = batch(id),
    r = user().role;
  showDialog(
    "批次操作",
    `<div class="detail-summary"><p class="row-id">批次 #PC${pad(b.id)} · ${escape(b.route)} · ${b.quantity} 件</p><h3>${escape(b.title)}</h3>${badge(b.status, "batch")}</div><p class="notice">接收要求：${escape(b.requirements)}</p><div class="record-actions wrap stack">${r === "school" && ["draft", "published"].includes(b.status) ? button("纠正分组与去向", "edit-batch", id) + button("撤回并释放来源", "withdraw-batch", id, "danger") : ""}${r === "school" && b.status === "draft" ? button("发布供机构认领", "publish-batch", id, "primary") : ""}${r === "school" && ["claimed", "receipt_issue"].includes(b.status) ? button("重新开放机构认领", "release-batch", id) : ""}${r === "school" && b.status === "receipt_issue" ? button("核实接收差异", "resolve-receipt", id, "primary") : ""}${r === "school" && b.result_status === "pending" ? button("审核最新结果", "review-result", id, "primary") : ""}${r === "institution" && b.status === "published" ? (b.eligible ? button("符合范围，认领批次", "claim-batch", id, "primary") : '<p class="notice">本机构合作状态或接收范围不符合此批次。</p>') : ""}${r === "institution" && b.institution_id === user().id && b.status === "claimed" ? button("核对并接收实物", "receive-batch", id, "primary") + button("清单存在差异", "receipt-issue", id) : ""}${r === "institution" && b.institution_id === user().id && ["received", "processed"].includes(b.status) && b.result_status !== "pending" ? button(b.result_status === "rejected" ? "按退回理由修改重交" : "登记处理进展", "process-batch", id, "primary") : ""}${r === "institution" && b.result_status === "approved" ? button("补充证明", "supplement-batch", id) : ""}${r === "institution" && b.status === "processed" && b.result_status === "approved" && b.stock_state === "in_stock" && b.usable ? button("申请公益上架", "new-listing", id, "primary") : ""}${r === "school" || b.institution_id === user().id ? button("查看全部处理修订", "result-history", id, "text") : ""}</div>`,
  );
}
function listingForm(l, batchId) {
  const sources = state.batches.filter(
    (b) =>
      b.institution_id === user().id &&
      b.status === "processed" &&
      b.result_status === "approved" &&
      b.stock_state === "in_stock" &&
      b.usable,
  );
  if (!l && !sources.length) {
    toast("请先完成处理结果审核，且须有仍在库可用物品", true);
    return;
  }
  showDialog(
    l ? "修改公益物品并重交" : "申请公益物品上架",
    `<p class="dialog-intro">维修未完成、已对外捐出或不在库的物品不得上架。</p>${
      !l
        ? selectField(
            "已审核来源批次",
            "batchId",
            sources.map((b) => [
              b.id,
              `#${b.id} ${b.title} · 可用库存 ${b.inventory_quantity}`,
            ]),
            batchId,
          )
        : `<p class="notice">来源批次 #${l.batch_id}，原审核意见：${escape(l.review_note)}</p>`
    }<div class="form-grid">${field("物品名称", "title", "text", l?.title || "", 'maxlength="80"')}${selectField("物品类别", "category", categories(), l?.category)}${field("发布数量", "quantity", "number", l?.total || 1, 'min="1" max="500"')}${field("每件所需积分", "points", "number", l?.points ?? 20, 'min="0" max="100000"')}${field("每人累计领取上限", "perPersonLimit", "number", l?.per_person_limit || 2, 'min="1" max="500"')}${field("成色与功能", "condition", "text", l?.item_condition || "", 'maxlength="150"')}</div>${textarea("物品描述", "description", "用途、说明和注意事项", l?.description || "")}${gallery(l?.photos)}${upload("物品照片", "photos", !l)}<div class="form-grid">${selectField("所在校区", "campus", state.boot.campuses, l?.campus)}${field("领取地点", "pickup", "text", l?.pickup || "", 'maxlength="200"')}${field("领取开始", "pickupStart", "datetime-local", l ? localDate(l.pickup_start) : localDate(new Date()))}${field("领取截止", "pickupEnd", "datetime-local", l ? localDate(l.pickup_end) : localDate(Date.now() + 7 * 86400000))}</div>${pickField("listing-pickup", "在地图上标出领取地点", "选填。点已有的回收点标记可以直接带入地点；也可以在别处点一下自行标记。", l, {
      campus: l?.campus || user().campus,
      fill: "pickup",
      pickHint: "点一下地图，标出领取地点",
      pickLabel: "领取地点",
      markers: (state.publicMap?.points || []).filter(hasSpot).map((p) =>
        pointMarker(p, {
          key: "p" + p.id,
          select: {
            name: "pickup",
            value: p.name,
            fill: { lat: p.lat, lng: p.lng, campus: p.campus },
          },
        }),
      ),
    })}${selectField(
      "当前实物状态",
      "stockState",
      [
        ["in_stock", "仍在库"],
        ["donated", "已捐出（不可上架）"],
        ["repairing", "维修未完成（不可上架）"],
      ],
      "in_stock",
    )}${check("已经核实物品可正常使用", "usable", true)}`,
    (input) =>
      mutation(
        l ? `/listings/${l.id}` : "/listings",
        input,
        "物品资料已提交学校审核",
        l ? "PUT" : "POST",
      ),
  );
  presetFiles({ photos: l?.photos || [] });
}
function listingDetails(id) {
  const l = listing(id),
    r = user().role;
  showDialog(
    "公益物品详情",
    `<div class="detail-hero"><div class="detail-photo">${picture(l)}</div><div class="detail-summary"><p class="row-id">${escape(l.category)} · ${escape(l.campus)}</p><h3>${escape(l.title)}</h3>${badge(l.status, "listing")}<p>${escape(l.description)}</p><p class="detail-price"><span class="hang-tag price"><b>${l.points}</b> 积分 / 件</span></p></div></div>${l.photos?.length > 1 ? gallery(l.photos) : ""}<dl class="detail-grid"><div><dt>成色</dt><dd>${escape(l.item_condition)}</dd></div><div><dt>库存</dt><dd>实物 ${l.total} · 已预留 ${l.reserved} · 可预约 ${l.available}</dd></div><div><dt>每人限额</dt><dd>${l.per_person_limit} 件</dd></div><div><dt>领取安排</dt><dd>${date(l.pickup_start)} 至 ${date(l.pickup_end)}<br>${escape(l.campus)} · ${escape(l.pickup)}</dd></div></dl>${placeMap("listing", l, l.pickup)}<p class="muted">发布方 ${escape(l.publisher_name)} · 来源 ${l.batch_id ? "批次 #PC" + pad(l.batch_id) : "课堂初始库存"}</p>${l.review_note ? `<p class="notice">审核说明：${escape(l.review_note)}</p>` : ""}<div class="dialog-actions wrap">${r === "member" && l.status === "approved" ? button("预约领取", "reserve", id, "primary") : ""}${r === "school" && l.status === "pending" ? button("审核", "review-listing", id, "primary") : ""}${r === "school" && ["approved", "ended"].includes(l.status) ? button("核实下架", "withdraw-listing", id, "danger") : ""}${r === "institution" && l.status === "rejected" ? button("修改并重交", "edit-listing", id, "primary") : ""}</div>`,
  );
}
export const handlers = {
  "close-dialog": closeDialog,
  "login-form": () => showAuth("login"),
  "register-form": () => showAuth("register"),
  "registration-pending": (created) =>
    showPanel(
      `<div class="pending-panel"><span class="brand-mark">${icon("check")}</span><h2 id="dialog-title">注册申请已提交</h2><p>${escape(created.name)}，你的账号 <b>${escape(created.username)}</b> 正在等待学校核验身份。</p><p class="muted">核验通过后就可以用这个账号登录。没有通过的话，登录时会看到原因。</p>${button("知道了", "close-dialog", "", "primary large wide")}</div>`,
    ),
  "approve-registration": (id) => {
    const u = state.registrations.find((row) => row.id === Number(id));
    confirmAction(
      "核验通过并开通账号",
      `确认 ${u?.name || ""}（${u?.student_id || "—"}，${u?.email || "—"}）是本校师生。通过后对方即可登录。`,
      (input) =>
        mutation(`/registrations/${id}/review`, { ...input, approve: true }, "已通过，账号已开通"),
      "核验通过",
    );
  },
  "reject-registration": (id) => {
    const u = state.registrations.find((row) => row.id === Number(id));
    showDialog(
      "注册核验不通过",
      `<p class="dialog-intro">${escape(u?.name || "")} 登录时会看到这里写的原因，核对信息后可以重新申请。</p>${textarea("不通过的原因", "reason", "例如：学号与姓名对不上，请核对后重新申请", "")}`,
      (input) =>
        mutation(`/registrations/${id}/review`, { ...input, approve: false }, "已标记为不通过"),
      "确认不通过",
    );
  },
  "send-code": async () => {
    const form = document.querySelector("#auth-form"),
      note = form?.querySelector("[data-code-note]"),
      email = form?.elements.email?.value.trim().toLowerCase() || "",
      domains = state.registration?.domains || ["tongji.edu.cn"];
    if (!form) return;
    if (!domains.includes(email.split("@")[1] || ""))
      return toast(`请填写 @${domains.join("、@")} 校园邮箱`, true);
    const result = await api("/register/code", "POST", { email });
    if (result.sent) {
      note.textContent = `验证码已发到 ${email}，10 分钟内有效。没收到的话看一下垃圾邮件箱。`;
      toast("验证码已发送");
    }
    form.elements.code.focus();
  },
  "open-login": () => showAuth("login"),
  "open-register": () => showAuth("register"),
  "scroll-to": (id) =>
    document.getElementById(id)?.scrollIntoView({
      behavior: matchMedia("(prefers-reduced-motion: reduce)").matches
        ? "auto"
        : "smooth",
      block: "start",
    }),
  "demo-account": (id) => {
    if (!$("#auth-form") || state.authMode !== "login") showAuth("login");
    const f = $("#auth-form");
    f.elements.username.value = id;
    f.elements.password.value = "JxyDemo2026!";
    for (const chip of f.parentElement.querySelectorAll(".demo-accounts .chip"))
      chip.classList.toggle("active", chip.dataset.id === id);
    f.querySelector('[type="submit"]').focus();
    toast("已选择体验身份，点“登录”进入");
  },
  "clear-search": () => {
    state.query = "";
    state.filter = "全部";
    state.campus = "全部校区";
    state.render();
  },
  logout: async () => {
    await api("/logout", "POST", {});
    state.boot = null;
    state.authMode = "login";
    state.query = "";
    state.filter = "全部";
    state.campus = "全部校区";
    state.mapCampus = null;
    history.replaceState(null, "", location.pathname);
    state.render();
    window.scrollTo(0, 0);
    toast("已退出登录");
  },
  filter: (value) => {
    state.filter = value;
    state.render();
  },
  "place-search": async (name) => {
    const input = document.querySelector(`[data-place-query="${name}"]`),
      list = document.querySelector(`[data-place-results="${name}"]`);
    if (!input || !list) return;
    const q = input.value.trim();
    if (q.length < 2) return toast("至少输入两个字再搜索", true);
    const campus = input.form?.elements.campus?.value || "";
    list.hidden = false;
    list.innerHTML = `<li class="place-none">正在搜索…</li>`;
    let items = [];
    try {
      ({ items } = await api(
        `/places?q=${encodeURIComponent(q)}&campus=${encodeURIComponent(campus)}`,
      ));
    } catch (error) {
      list.innerHTML = `<li class="place-none">${escape(error.message)}</li>`;
      return;
    }
    state.placeResults = { ...state.placeResults, [name]: items };
    list.innerHTML = items.length
      ? items
          .map(
            (item, index) =>
              `<li><button type="button" data-action="place-pick" data-id="${name}|${index}">${icon("pin")}<span><b>${escape(item.name)}</b><small>${escape(item.address)}</small></span></button></li>`,
          )
          .join("")
      : `<li class="place-none">没有找到“${escape(q)}”。换个说法试试，或直接在地图上点一下。</li>`;
  },
  "place-pick": (id) => {
    const [name, index] = id.split("|"),
      item = state.placeResults?.[name]?.[Number(index)],
      input = document.querySelector(`[data-place-query="${name}"]`),
      list = document.querySelector(`[data-place-results="${name}"]`);
    if (!item || !input) return;
    mapOf(name)?.setPick(item, "search");
    const field = input.form?.elements[input.dataset.placeFill];
    if (field) field.value = field.dataset.auto = item.name;
    list.hidden = true;
    input.value = item.name;
  },
  "remove-file": (id) => {
    const [name, index] = id.split("|");
    if (!state.existingFiles?.[name]) return;
    state.existingFiles[name].splice(Number(index), 1);
    state.removedFiles = { ...state.removedFiles, [name]: true };
    showKept(name);
  },
  "reset-files": (name) => {
    const form = document.querySelector("#dialog-form"),
      input = form?.querySelector(`input[type="file"][name="${name}"]`);
    if (!input) return;
    input.value = "";
    if (form.fileTasks) delete form.fileTasks[name];
    showKept(name);
  },
  "map-campus": (value) => {
    state.mapCampus = value;
    state.render();
  },
  "map-focus": (key) => {
    const map = mapOf("main") || mapOf("landing");
    if (!map) return;
    map.select(key);
    const box = map.el.getBoundingClientRect();
    if (box.top < 0 || box.bottom > innerHeight)
      map.el.scrollIntoView({ block: "nearest", behavior: "smooth" });
  },
  "book-at-point": (id) => {
    const p = state.locations.find((p) => p.id === Number(id));
    if (!p) return;
    const d = state.donations.find(
      (d) =>
        ["submitted", "cancelled"].includes(d.status) &&
        p.categories.includes(d.category),
    );
    if (!d) {
      toast("先提交一件这个点位接收的旧物，再预约投放到这里");
      return donationForm();
    }
    appointmentForm({
      ...d,
      method: "定点回收",
      point_id: p.id,
      campus: p.campus,
      lat: null,
      lng: null,
    });
  },
  profile: () => {
    const u = user();
    showDialog(
      "个人资料",
      `<p class="dialog-intro">${escape(u.username)} · ${roles[u.role]}。修改资料不会改变身份。</p>${field("姓名 / 机构显示名称", "name", "text", u.name, 'maxlength="40"')}${selectField("所在校区", "campus", state.boot.campuses, u.campus)}${field("本人联系方式", "contact", "text", u.contact, 'maxlength="100"')}<div class="record-actions">${button("修改登录密码", "password", "", "text")}<a class="btn text" href="/" target="_blank" rel="noopener">在新窗口登录其他账号</a></div>`,
      (input) => mutation("/profile", input, "个人资料已保存", "PUT"),
    );
  },
  password: () =>
    showDialog(
      "修改登录密码",
      `${field("当前密码", "oldPassword", "password", "", 'autocomplete="current-password"')}${field("新密码（10–128 位）", "password", "password", "", 'minlength="10" maxlength="128" autocomplete="new-password"')}`,
      async (input) => {
        await api("/password", "POST", input);
        closeDialog();
        state.boot = null;
        state.render();
        toast("密码已更新，请重新登录");
      },
    ),
  "new-donation": () => donationForm(),
  "edit-draft": (id) => donationForm(donation(id)),
  "donation-detail": donationDetail,
  notifications: showNotifications,
  "open-notification": async (id) => {
    const { unread, donationId } = await api(
      `/notifications/${id}/read`,
      "POST",
      {},
    );
    if (!state.boot) return;
    state.boot.unreadNotifications = unread;
    state.render();
    try {
      await donationDetail(donationId);
    } catch (error) {
      await showNotifications();
      toast(error.message, true);
    }
  },
  book: (id) => appointmentForm(donation(id)),
  reschedule: (id) => appointmentForm(donation(id), true),
  assign: (id) =>
    showDialog(
      "学校安排回收人员",
      `${selectField(
        "回收员",
        "collectorId",
        staff().map((u) => [u.id, `${u.name} · ${u.campus}`]),
      )}${textarea("安排说明（选填）", "reason", "无人接单或原人员停用时，可重新安排", "", false)}<p class="notice">${donation(id)?.status === "collected" ? "交接已经确认，原回收员已停用或转岗：改由所选回收员完成分类和计分。" : "固定投放不派上门任务；已接单且人员可用时，应由双方协商改约。"}</p>`,
      (input) =>
        mutation(
          `/donations/${id}/assign`,
          input,
          donation(id)?.status === "collected" ? "已改由新的回收员完成分类" : "任务已分配给回收员",
        ),
    ),
  depart: (id) =>
    showDialog(
      "出发前往约定地点",
      `<p class="dialog-intro">出发后，提交者能在详情里看到你的实时位置和预计到达时间；登记交接后自动停止共享。</p>${state.demo ? check("演示：这台电脑不会移动，模拟骑行过去（约 50 秒）", "simulate", true) : ""}<p class="notice">${icon("locate")}浏览器会询问是否允许使用位置。不允许也可以出发，只是对方看不到你的位置。</p>`,
      async (input) => {
        const d = donation(id),
          here = await currentSpot();
        await api(`/donations/${id}/depart`, "POST", {
          ...(here || {}),
          requestKey: input.requestKey,
        });
        if (input.simulate && d) {
          const base = state.locations.find(
            (p) => p.campus === d.campus && hasSpot(p),
          );
          simulateTrip(
            d,
            here || (base ? { lat: Number(base.lat), lng: Number(base.lng) } : null),
          );
        }
        await state.refresh();
        state.render();
        toast("已出发，正在向提交者共享位置");
        await donationDetail(id);
      },
      "出发",
    ),
  arrive: (id) =>
    confirmAction(
      "已到达约定地点",
      "提交者会收到“回收员已到达”的通知。见面核对后，再登记实物交接。",
      async (input) => {
        await api(`/donations/${id}/arrive`, "POST", input);
        stopSharing();
        await state.refresh();
        state.render();
        toast("已通知提交者你到了");
        await donationDetail(id);
      },
      "确认到达",
    ),
  "delete-draft": (id) =>
    confirmAction(
      "删除这份草稿？",
      "删除后不能恢复，随草稿上传的照片也会一并删除。已提交的旧物不受影响。",
      async (input) => {
        await api(`/donations/${id}/delete`, "POST", input);
        closeDialog();
        state.dialogRefresh = null;
        await state.refresh();
        state.render();
        toast("草稿已删除");
      },
      "删除草稿",
    ),
  claim: (id) =>
    confirmAction(
      "接受学校分配的任务",
      "请按原安排交接，必要时发起改约由用户确认。",
      (input) => mutation(`/donations/${id}/claim`, input, "已接受回收任务"),
    ),
  decline: (id) =>
    showDialog(
      "拒单并交学校重派",
      textarea("拒单原因", "reason", "说明无法承接的原因"),
      (input) =>
        mutation(
          `/donations/${id}/decline`,
          input,
          "拒单原因已记录，等待学校重派",
        ),
    ),
  "accept-change": (id) =>
    confirmAction(
      "同意新安排",
      "确认后新的时间、地点和方式生效，双方将看到更新。",
      (input) =>
        mutation(
          `/donations/${id}/decide-change`,
          { ...input, accept: true },
          "改约双方已确认，新安排生效",
        ),
    ),
  "reject-change": (id) =>
    confirmAction(
      "保留原安排",
      "不同意本次改约，系统保留原时间、地点和方式。",
      (input) =>
        mutation(
          `/donations/${id}/decide-change`,
          { ...input, accept: false },
          "已保留原安排",
        ),
    ),
  "cancel-donation": (id) =>
    showDialog(
      "取消交接前的预约",
      textarea("取消原因", "reason", "请说明原因"),
      (input) =>
        mutation(
          `/donations/${id}/cancel`,
          input,
          "预约已取消，相关人员可见记录",
        ),
    ),
  handover: (id) => {
    const d = donation(id);
    showDialog(
      "登记实际交接",
      `<p class="dialog-intro">实际数量与照片提交后，由用户确认。分类和计分在双方确认之后办理。</p><div class="form-grid">${field("实际数量（件）", "quantity", "number", d.quantity, 'min="1" max="500"')}${field("实际重量（kg）", "weight", "number", "", 'min="0.001" max="5000" step="0.001"')}</div>${upload("交接照片（至少 1 张；与原照片合计最多 5 张）")}${textarea("数量差异或其他说明", "note", "数量与预计不符时必填", "", false)}`,
      (input) =>
        mutation(
          `/donations/${id}/handover`,
          input,
          "交接已登记，等待用户核对",
        ),
    );
  },
  "confirm-handover": (id) => {
    const d = donation(id);
    confirmAction(
      "核对并确认交接",
      `请核对实际交付 ${d.actual_quantity} 件、${num(d.weight)} kg 和交接照片。确认后由回收员分类，再按生效规则计分。`,
      (input) =>
        mutation(
          `/donations/${id}/confirm`,
          input,
          "双方已确认，等待回收员分类",
        ),
    );
  },
  dispute: (id) =>
    showDialog(
      "交接信息退回修改",
      textarea("异议原因", "reason", "请说明数量、重量或照片哪里不一致"),
      (input) =>
        mutation(`/donations/${id}/dispute`, input, "已退回回收员更正"),
    ),
  classify: (id) =>
    showDialog(
      "初步分类并自动计分",
      `${selectField("分类结果", "classification", state.boot.classifications)}<p class="notice">仅已完成双方确认的旧物可分类。提交后按此时生效的类别与数量 / 重量标准发放一次积分，保存规则版本和来源。</p>`,
      (input) =>
        mutation(
          `/donations/${id}/classify`,
          input,
          "分类已保存，回收积分已发放",
        ),
    ),
  "donation-photos": (id) => {
    const d = donation(id);
    showDialog(
      "调整交接前的旧物照片",
      `<p class="dialog-intro">单订单旧物和交接照片合计最多 5 张。替换当前旧物照片不会删除原操作记录。</p>${gallery(d.photos)}${upload("新的完整旧物照片（可不选以清空）", "photos", false)}`,
      (input) => mutation(`/donations/${id}/photos`, input, "旧物照片已调整"),
    );
  },
  "donation-issue": (id) =>
    showDialog(
      "登记交接异常",
      `${textarea("异常说明", "reason", "物品不符、无法交接或需要学校核实的情况")}${upload("补充照片（选填）", "photos", false)}`,
      (input) =>
        mutation(`/donations/${id}/issue`, input, "异常已提交学校核实"),
    ),
  "void-donation": (id) =>
    showDialog(
      "核实撤销回收记录",
      `${textarea("核实依据", "reason", "说明撤销原因及核实结论")}<p class="notice">已发回收积分会冲回。已加入有效批次的来源须先处理批次，不能直接撤销。</p>`,
      (input) => mutation(`/donations/${id}/void`, input, "记录已核实撤销"),
    ),
  "resolve-issue": (id) =>
    showDialog(
      "处理交接异常",
      `${selectField("处理决定", "decision", [
        ["continue", "核实后继续交接"],
        ["terminate", "终止任务"],
      ])}${textarea("核实理由与处理结果", "response", "说明核实过程和决定依据")}`,
      (input) =>
        mutation(`/handover-issues/${id}/resolve`, input, "异常处理结论已保存"),
    ),
  "new-batch": () => batchForm(),
  "edit-batch": (id) => batchForm(batch(id)),
  "batch-actions": batchActions,
  "publish-batch": (id) =>
    confirmAction(
      "发布待认领批次",
      "核对来源清单和处理方向，符合接收范围的机构可以认领。",
      (input) => mutation(`/batches/${id}/publish`, input, "批次已发布"),
    ),
  "withdraw-batch": (id) =>
    showDialog(
      "撤回未认领批次",
      textarea("撤回原因", "reason", "原来源将释放，可重新合批"),
      (input) =>
        mutation(`/batches/${id}/withdraw`, input, "批次已撤回，来源已释放"),
    ),
  "claim-batch": (id) =>
    confirmAction(
      "机构认领处理批次",
      "请确认本机构接收范围和能力，认领后由本机构核对接收。",
      (input) =>
        mutation(`/batches/${id}/claim`, input, "本机构已认领，等待核对实物"),
    ),
  "release-batch": (id) =>
    showDialog(
      "重新开放机构认领",
      textarea("核实原因", "reason", "说明原机构无法接收或暂停合作的情况"),
      (input) =>
        mutation(`/batches/${id}/release`, input, "批次已重新开放认领"),
    ),
  "receive-batch": (id) => {
    const b = batch(id);
    showDialog(
      "按批次清单核对接收",
      `${field("实物核对数量", "quantity", "number", b.quantity, `min="1" max="${b.quantity}"`)}${textarea("接收说明（选填）", "note", "物品状态或其他接收说明", "", false)}<p class="notice">与清单存在差异请返回“清单存在差异”，学校核实前不能处理。</p>`,
      (input) =>
        mutation(`/batches/${id}/receive`, input, "已核对一致并接收批次"),
    );
  },
  "receipt-issue": (id) =>
    showDialog(
      "登记批次接收差异",
      textarea("差异说明", "reason", "说明物品或数量与清单不一致的情况"),
      (input) =>
        mutation(
          `/batches/${id}/receipt-issue`,
          input,
          "差异已交学校核实，处理已暂停",
        ),
    ),
  "resolve-receipt": (id) =>
    showDialog(
      "学校核实接收差异",
      `${selectField("处理决定", "decision", [
        ["continue", "核实后重新核对接收"],
        ["terminate", "终止批次并释放来源"],
      ])}${textarea("核实结论与依据", "reason", "说明核查过程和处理办法")}`,
      (input) =>
        mutation(`/batches/${id}/resolve-receipt`, input, "接收差异核实已保存"),
    ),
  "process-batch": (id) => processForm(batch(id)),
  "supplement-batch": (id) => processForm(batch(id), true),
  "result-history": async (id) => {
    const rows = await api(`/batches/${id}/results`);
    showDialog(
      "处理结果全部修订",
      rows
        .map(
          (r) =>
            `<section class="revision"><h3>修订 ${r.revision} ${badge(r.status, "result")}</h3><p>${date(r.process_time)} · ${r.quantity} 件 · ${r.progress === "completed" ? "已完成" : "处理中"}</p><p>${escape(r.result)}</p>${gallery(r.proofs)}<p class="notice">${escape(r.review_note) || "待学校审核"}</p></section>`,
        )
        .join("") || '<p class="muted">暂无处理结果。</p>',
    );
  },
  "review-result": async (id) => {
    const b = batch(id),
      history = await api(`/batches/${id}/results`),
      r = history.find((p) => p.id === b.latest_result_id);
    showDialog(
      "学校审核处理结果",
      `<h3>${escape(b.title)} · 修订 ${r.revision}</h3><p>${date(r.process_time)} · ${r.quantity} 件 · ${r.progress === "completed" ? "已完成" : "处理中"}</p><p>${escape(r.result)}</p>${gallery(r.proofs)}<p class="notice">实物状态：${stockStates[r.stock_state] || escape(r.stock_state)} · 可用：${r.usable ? "是" : "否"} · 在库可用 ${r.inventory_quantity} 件</p>${selectField(
        "审核结论",
        "status",
        [
          ["approved", "通过并更新师生可见结果"],
          ["rejected", "退回机构修改"],
        ],
      )}${textarea("审核依据与说明", "reason", "通过或退回的具体理由")}`,
      (input) =>
        mutation(`/process-results/${r.id}/review`, input, "结果审核已保存"),
    );
  },
  "new-listing": (id) => listingForm(null, id),
  "edit-listing": (id) => listingForm(listing(id)),
  "listing-detail": listingDetails,
  "review-listing": (id) => {
    const l = listing(id);
    showDialog(
      "学校审核公益物品",
      `<h3>${escape(l.title)}</h3><p>${escape(l.description)} · ${escape(l.item_condition)}</p>${gallery(l.photos)}<p class="notice">来源：${l.batch_id ? "批次 #PC" + pad(l.batch_id) : "课堂初始库存"} · ${l.total} 件 · 每件 ${l.points} 分<br>领取 ${date(l.pickup_start)} 至 ${date(l.pickup_end)}，${escape(l.pickup)}</p>${selectField(
        "审核结论",
        "status",
        [
          ["approved", "通过并上架"],
          ["rejected", "退回补充修改"],
        ],
      )}${textarea("审核依据", "reason", "说明可用状态、在库核实与资料检查结果")}`,
      (input) =>
        mutation(`/listings/${id}/review`, input, "物品审核结果已保存"),
    );
  },
  "withdraw-listing": (id) =>
    showDialog(
      "核实下架物品",
      `${textarea("下架依据", "reason", "说明物品状态或安排变化")}<p class="notice">未领取预约会取消并解冻积分。已领取记录保留。</p>`,
      (input) =>
        mutation(
          `/listings/${id}/withdraw`,
          input,
          "物品已下架，未领取预约已解冻",
        ),
    ),
  reserve: (id) => {
    const l = listing(id);
    if (l.available < 1) {
      toast("暂时没有可预约库存", true);
      return;
    }
    showDialog(
      "预约一份需要的日常",
      `<div class="detail-hero"><div class="detail-photo">${picture(l)}</div><div class="detail-summary"><p class="row-id">${escape(l.category)} · ${escape(l.campus)}</p><h3>${escape(l.title)}</h3><p>${escape(l.item_condition)}。${escape(l.description)}</p><p class="detail-price"><span class="hang-tag price"><b>${l.points}</b> 积分 / 件</span></p></div></div><p class="notice">可用 ${state.boot.balance} 分，已冻结 ${state.boot.frozen} 分。<br>领取时间：${date(l.pickup_start)} 至 ${date(l.pickup_end)}<br>领取地点：${escape(l.campus)} · ${escape(l.pickup)}</p>${field("预约数量", "quantity", "number", 1, `min="1" max="${Math.min(l.available, l.per_person_limit)}"`)}<p class="muted">成功后先冻结积分、预留物品；领取核销时才扣除。每人累计最多 ${l.per_person_limit} 件。取消或超时自动解冻。</p>`,
      (input) =>
        mutation(
          "/reservations",
          { ...input, listingId: l.id },
          "预约成功，请在“我的领取”查看凭证",
        ),
      "冻结积分并预约",
    );
  },
  "cancel-reservation": (id) =>
    confirmAction(
      "取消领取预约",
      "未领取且在期限内的预约可以取消，积分恢复可用，物品重新开放。",
      (input) =>
        mutation(`/reservations/${id}/cancel`, input, "已取消，积分已解冻"),
    ),
  redeem: (code) =>
    showDialog(
      "学校核销公益领取",
      `<p class="dialog-intro">请现场核对领取凭证、物品和数量，实际交付后再核销。</p>${field("领取凭证", "code", "text", code, 'maxlength="40" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="16 位领取码，带空格直接粘贴也可以"')}`,
      (input) => {
        // 凭证在页面上按四位一组显示，粘贴进来会带空格：统一去掉再核销。
        const value = String(input.code || "")
          .replace(/[\s-]+/g, "")
          .toUpperCase();
        if (value.length !== 16)
          throw new Error(
            `领取凭证应为 16 位，现在是 ${value.length} 位，请检查是否复制完整`,
          );
        return mutation(
          "/reservations/redeem",
          { ...input, code: value },
          "学校核销成功，已扣除冻结积分并记录实际交付",
        );
      },
      "已核对交付，确认核销",
    ),
  "new-complaint": (target) => {
    const choices = [
      ...state.donations
        .filter((d) => !["draft", "submitted"].includes(d.status))
        .map((d) => [`donation:${d.id}`, `旧物 #${d.id} ${d.title}`]),
      ...state.reservations.map((r) => [
        `reservation:${r.id}`,
        `领取 #${r.id} ${r.title}`,
      ]),
    ];
    if (!choices.length) {
      toast("暂无本人相关业务可关联", true);
      return;
    }
    showDialog(
      "提交关联业务投诉",
      `${selectField("关联记录", "target", choices, target)}${selectField("问题类型", "problemType", ["预约安排", "交接差异", "处理进度", "积分问题", "公益领取", "其他"])}${field("问题标题", "subject", "text", "", 'maxlength="80"')}${textarea("问题情况", "content", "请说明发生时间、经过和需要核实的内容")}${textarea("期望处理结果", "expected", "希望如何解决")}${upload("补充证明（选填）", "evidence", false, true)}`,
      (input) => {
        const [targetType, targetId] = input.target.split(":");
        return mutation(
          "/complaints",
          { ...input, targetType, targetId },
          "投诉已提交，等待学校核实",
        );
      },
    );
  },
  "supplement-complaint": (id) =>
    showDialog(
      "追加工单材料",
      `${textarea("补充说明", "content", "原材料和本次补充均会保留")}${upload("补充照片或证明（选填）", "photos", false, true)}`,
      (input) => mutation(`/complaints/${id}/supplement`, input, "材料已追加"),
    ),
  "authorize-complaint": (id) =>
    showDialog(
      "授权相关工作人员",
      `${selectField(
        "相关人员",
        "userId",
        state.users
          .filter(
            (u) => ["collector", "institution"].includes(u.role) && u.enabled,
          )
          .map((u) => [u.id, `${u.name} · ${roles[u.role]}`]),
      )}<p class="notice">授权后，此人员可查看工单并补充说明、照片。无关用户无法查看。</p>`,
      (input) =>
        mutation(`/complaints/${id}/authorize`, input, "相关人员已获授权"),
    ),
  "resolve-complaint": (id) =>
    showDialog(
      "反馈核实结果",
      `${textarea("处理理由", "reason", "说明业务记录、证据及核实依据")}${textarea("处理办法", "response", "说明已采取或计划采取的措施")}<p class="notice">提交后等待投诉人确认，学校答复不会直接结案。</p>`,
      (input) =>
        mutation(
          `/complaints/${id}/resolve`,
          input,
          "答复已保存，等待用户确认",
        ),
    ),
  "confirm-complaint": (id) =>
    confirmAction(
      "认可结果并确认结案",
      "确认后保存确认时间并结束工单，原投诉、材料与处理结果保留。",
      (input) =>
        mutation(`/complaints/${id}/confirm`, input, "投诉已由本人确认结案"),
    ),
  appeal: (id) =>
    showDialog(
      "申请一次投诉复核",
      textarea("复核理由", "reason", "说明仍有异议的部分和需进一步核实的依据"),
      (input) =>
        mutation(
          `/complaints/${id}/appeal`,
          input,
          "复核申请已提交，原答复已保留",
        ),
    ),
  "adjust-points": (id) =>
    showDialog(
      "按核实结论更正积分",
      `${field("更正积分（正数补发，负数冲回）", "delta", "number", "", 'min="-100000" max="100000"')}${textarea("更正依据", "reason", "说明核实结论及关联业务")}<p class="notice">仅更正本工单投诉人的积分，保留来源和操作记录，可能产生负余额。</p>`,
      (input) =>
        mutation(
          `/complaints/${id}/adjust-points`,
          { ...input, operationId: input.requestKey },
          "积分更正已记录",
        ),
    ),
  "edit-location": (id) => {
    const p = id ? state.locations.find((p) => p.id === Number(id)) : null;
    showDialog(
      p ? "维护固定投放点" : "新增固定投放点",
      `<div class="form-grid">${field("点位名称", "name", "text", p?.name || "", 'maxlength="80"')}${selectField("所在校区", "campus", state.boot.campuses, p?.campus)}${field("地点", "location", "text", p?.location || "", 'maxlength="200"')}${field("联系人", "contact", "text", p?.contact || "", 'maxlength="100"')}${field("开放时间", "openTime", "time", p?.open_time || "09:00")}${field("结束时间", "closeTime", "time", p?.close_time || "18:00")}</div>${checkGroup("接收类别", "categories", categories(), p?.categories || categories())}${checkGroup(
        "点位工作人员",
        "staffIds",
        staff().map((u) => [u.id, u.name]),
        p?.staff_ids || [],
      )}${pickField("edit-point", "在地图上标出点位", "师生在地图上找投放点、回收员导航都用这个位置。", p, { campus: p?.campus || user().campus, fill: "location", pickHint: "点一下地图，标出点位的位置", pickLabel: p?.name || "点位位置" })}${check("当前开放", "enabled", p ? !!p.enabled : true)}`,
      (input) =>
        mutation(
          p ? `/locations/${p.id}` : "/locations",
          input,
          "回收点资料已保存",
          p ? "PUT" : "POST",
        ),
    );
  },
  "edit-institution": (id) => {
    const i = state.institutions.find((i) => i.id === Number(id));
    showDialog(
      "维护机构资料与合作资格",
      `${field("机构名称", "name", "text", i.name, 'maxlength="40"')}${field("联系人", "contact", "text", i.contact, 'maxlength="100"')}${checkGroup("接收物品类别", "categories", categories(), i.categories)}${textarea("合作资格材料与核实依据", "qualification", "填写资格材料或核实说明", i.qualification)}${gallery(i.proofs)}${upload("资格证明（选填）", "proofs", false, true)}${check("学校已核实合作资格", "approved", !!i.approved)}${check("合作服务启用", "active", !!i.active)}<p class="notice">暂停合作后不能认领、接收或提交处理，但保留历史记录。未接收批次可由学校重新开放认领。</p>`,
      (input) =>
        mutation(
          `/institutions/${id}`,
          input,
          "机构资料及合作状态已更新",
          "PUT",
        ),
    );
    presetFiles({ proofs: i.proofs || [] });
  },
  "new-account": () =>
    showDialog(
      "新建协作账号",
      `<div class="form-grid">${field("登录账号", "username", "text", "", 'minlength="4" maxlength="30" pattern="[A-Za-z0-9_]{4,30}"')}${field("姓名 / 机构名", "name", "text", "", 'maxlength="40"')}${selectField("角色", "role", Object.entries(roles))}${selectField("校区", "campus", state.boot.campuses)}</div>${field("初始密码", "password", "password", "", 'minlength="10" maxlength="128" autocomplete="new-password"')}<p class="muted">新机构的合作资格和接收范围需学校核实。</p>`,
      (input) => mutation("/users", input, "账号已创建"),
    ),
  "edit-account": (id) => {
    const u = state.users.find((u) => u.id === Number(id));
    showDialog(
      "维护账号角色与启停",
      `<p class="dialog-intro">${escape(u.username)} · ${escape(u.name)}</p>${selectField("角色", "role", Object.entries(roles), u.role)}${selectField(
        "账号状态",
        "enabled",
        [
          [1, "启用"],
          [0, "停用"],
        ],
        u.enabled,
      )}<p class="notice">停用或角色变化会使已有登录失效，原业务记录保留。未完成任务由学校重新安排。</p>`,
      (input) =>
        mutation(
          `/users/${id}`,
          { ...input, enabled: Number(input.enabled) },
          "账号权限已更新",
          "PATCH",
        ),
    );
  },
  "new-activity": () =>
    showDialog(
      "核实线下活动参与",
      `<div class="form-grid">${field("成员登录账号", "username", "text", "", 'maxlength="30"')}${field("统一活动编号", "activityCode", "text", "", 'pattern="[A-Za-z0-9_-]{3,60}"')}${field("活动名称", "title", "text", "", 'maxlength="100"')}${field("核实积分", "points", "number", 10, 'min="0" max="5000"')}</div>${textarea("参与和计分核实依据", "note", "说明参与内容、完成时间和计分标准")}${upload("参与证明", "proofs", true, true)}`,
      (input) =>
        mutation("/activity-records", input, "参与记录已核实，积分已发放"),
    ),
  "void-activity": (id) =>
    showDialog(
      "撤销活动积分",
      textarea("核实撤销依据", "reason", "原奖励会冲回且保留记录"),
      (input) =>
        mutation(`/activity-records/${id}/void`, input, "活动记录已撤销"),
    ),
  certificate: async () => {
    const c = await api("/certificate");
    showDialog(
      "公益参与记录",
      `<div class="certificate"><img class="certificate-photo" src="${scene("seedling")}" alt=""><span class="brand-mark">${icon("leaf")}</span><p class="certificate-kicker">济续用 · 公益参与记录</p><h3>${escape(c.name)}</h3><p>${escape(c.campus)}</p><strong>${c.quantity}<small>件旧物，交给了下一位主人</small></strong><p>已确认交接 ${c.count} 次 · ${num(c.weight)} kg<br>另有 ${c.activities} 次已核实公益活动参与</p><hr><p>记录编号 ${c.number}<br>生成于 ${date(c.issuedAt)}</p><small>${escape(c.notice)}</small></div><div class="dialog-actions">${button(`${icon("download")} 打印 / 保存 PDF`, "print", "", "primary")}</div>`,
    );
  },
  print: () => window.print(),
  export: () => {
    const s = state.stats,
      rows = [
        ["统计类型", "类别或状态", "记录数", "数量", "重量kg"],
        ...s.donations.map((r) => [
          "筛选内提交",
          statuses[r.status] || r.status,
          r.count,
          r.quantity,
          r.weight,
        ]),
        ...s.categories.map((r) => [
          "筛选内已交接",
          r.category,
          r.count,
          r.quantity,
          r.weight,
        ]),
        ...s.routes.map((r) => [
          "已审核处理",
          r.route,
          r.count,
          r.quantity,
          "",
        ]),
        ...s.claims.map((r) => [
          "领取",
          statuses[r.status] || r.status,
          r.count,
          r.quantity,
          "",
        ]),
      ];
    const csv =
      "\uFEFF" +
      rows
        .map((r) =>
          r
            .map((v) => '"' + String(v ?? "").replace(/"/g, '""') + '"')
            .join(","),
        )
        .join("\r\n");
    const url = URL.createObjectURL(
        new Blob([csv], { type: "text/csv;charset=utf-8" }),
      ),
      a = document.createElement("a");
    a.href = url;
    a.download = "济续用-业务统计.csv";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  },
};
