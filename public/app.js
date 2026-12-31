import {
  state,
  $,
  api,
  restoreWindowSession,
  windowUrl,
  escape,
  toast,
  closeDialog,
  gallery,
} from "./core.js";
import { renderLanding, renderShell, navItems } from "./views.js";
import { handlers } from "./forms.js";
import { mountMaps, setMapConfig, mapOf } from "./map.js";
import { syncSharing } from "./track.js";

function render() {
  const active = document.activeElement,
    id = active?.id,
    selection = active?.selectionStart;
  const dialog = $("#dialog");
  // A session that ended leaves no business dialog to finish.
  if (!state.boot && dialog.open && !dialog.classList.contains("auth-dialog"))
    closeDialog();
  $("#app").innerHTML = state.boot ? renderShell() : renderLanding();
  mountMaps();
  syncSharing();
  const here = state.boot && navItems().find((item) => item[0] === state.view);
  document.title = here
    ? `${here[2]} · 济续用`
    : "济续用 · 把用不上的，交给用得上的人";
  if (id === "site-search") {
    const next = $("#site-search");
    if (next) {
      next.focus();
      next.setSelectionRange(selection, selection);
    }
  }
}
// Search and campus live in the header, so they can be used from any page.
function showMarket() {
  if (state.view === "market") return render();
  state.keepSearch = true;
  location.hash = "market";
}
async function refresh() {
  const boot = await api("/bootstrap"),
    role = boot.user.role;
  if (state.boot?.user.id !== boot.user.id)
    for (const key of [
      "donations",
      "batches",
      "listings",
      "reservations",
      "complaints",
      "users",
      "institutions",
      "locations",
      "issues",
      "activities",
      "audit",
    ])
      state[key] = [];
  state.boot = boot;
  state.demo = boot.demo;
  setMapConfig(boot.map);
  const paths =
    role === "admin"
      ? { users: "users", audit: "audit" }
      : {
          donations: "donations",
          listings: "listings",
          complaints: "complaints",
          ledger: "ledger",
        };
  if (["member", "school"].includes(role)) {
    paths.reservations = "reservations";
    paths.activities = "activity-records";
  }
  if (["collector", "institution", "school"].includes(role))
    paths.batches = "batches";
  if (["member", "collector", "school"].includes(role))
    paths.locations = "locations";
  if (["collector", "school"].includes(role)) paths.issues = "handover-issues";
  if (["school", "institution"].includes(role))
    paths.institutions = "institutions";
  if (role === "school") {
    paths.users = "users";
    paths.audit = "audit";
    const filters = new URLSearchParams();
    for (const [key, value] of Object.entries(state.reportFilter || {}))
      if (value)
        filters.set(
          key,
          ["from", "to"].includes(key) ? new Date(value).toISOString() : value,
        );
    paths.stats = "stats?" + filters;
  }
  // 公开的点位列表：机构发布领取地点时也要用，所有角色都取。
  paths.publicMap = "map";
  if (["school", "admin"].includes(role)) paths.registrations = "registrations";
  await Promise.all(
    Object.entries(paths).map(
      async ([key, path]) => (state[key] = await api("/" + path)),
    ),
  );
}
state.refresh = refresh;
state.render = render;

function updateConditional() {
  const form = $("#dialog-form");
  if (!form) return;
  if (form.elements.method && form.querySelector("[data-home]")) {
    const fixed = form.elements.method.value === "定点回收";
    for (const [name, hidden] of [
      ["home", fixed],
      ["point", !fixed],
    ]) {
      const section = form.querySelector(`[data-${name}]`);
      section.hidden = hidden;
      for (const control of section.querySelectorAll("input,select"))
        control.disabled = hidden;
    }
    if (fixed && form.elements.pointId) {
      const selected = state.locations.find(
        (p) => String(p.id) === form.elements.pointId.value,
      );
      if (selected) form.elements.campus.value = selected.campus;
      mapOf("book-point")?.highlight(form.elements.pointId.value);
    }
  }
  if (form.querySelector(".batch-sources")) {
    const route = form.elements.route.value;
    for (const label of form.querySelectorAll("[data-direction]")) {
      const hidden = label.dataset.direction !== route;
      label.hidden = hidden;
      const input = label.querySelector("input");
      input.disabled = hidden;
      if (hidden) input.checked = false;
    }
  }
}
state.updateConditional = updateConditional;

async function encodeImage(file) {
  if (file.type === "application/pdf") return file;
  if (!["image/png", "image/jpeg", "image/webp"].includes(file.type))
    throw new Error("请选择 PNG、JPEG、WebP 图片或允许的 PDF 证明");
  let image;
  try {
    if (typeof createImageBitmap === "function")
      image = await createImageBitmap(file);
    else
      image = await new Promise((resolve, reject) => {
        const picture = new Image(),
          url = URL.createObjectURL(file);
        picture.onload = () => {
          URL.revokeObjectURL(url);
          resolve(picture);
        };
        picture.onerror = () => {
          URL.revokeObjectURL(url);
          reject(new Error());
        };
        picture.src = url;
      });
  } catch {
    throw new Error("无法读取这张图片，请使用完整有效的图片");
  }
  const width = image.width || image.naturalWidth,
    height = image.height || image.naturalHeight,
    scale = Math.min(1, 1600 / Math.max(width, height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  image.close?.();
  const blob = await new Promise((resolve) =>
    canvas.toBlob(resolve, "image/jpeg", 0.86),
  );
  if (!blob) throw new Error("照片处理失败，请换一张图片");
  return new File([blob], file.name.replace(/\.[^.]+$/, ".jpg"), {
    type: "image/jpeg",
  });
}
function uploadFile(file) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", windowUrl("/api/files"));
    xhr.timeout = 30000;
    xhr.setRequestHeader(
      "Content-Type",
      file.type || "application/octet-stream",
    );
    xhr.setRequestHeader("X-File-Name", encodeURIComponent(file.name));
    xhr.onload = () => {
      try {
        const data = JSON.parse(xhr.responseText);
        xhr.status >= 200 && xhr.status < 300
          ? resolve(data.data)
          : reject(new Error(data.error?.message || "上传失败"));
      } catch {
        reject(new Error("上传响应异常"));
      }
    };
    xhr.onerror = () =>
      reject(new Error("上传中断，请重选附件重试，已填内容仍保留"));
    xhr.ontimeout = () =>
      reject(new Error("附件上传超过 30 秒，请检查网络后重试"));
    xhr.send(file);
  });
}

document.addEventListener("click", async (event) => {
  const element = event.target.closest("[data-action]");
  if (!element || element.disabled) return;
  const action = handlers[element.dataset.action];
  if (!action) return;
  const menu = element.closest("details.account-menu, details.tabs-more");
  if (menu) menu.open = false;
  element.disabled = true;
  try {
    await action(element.dataset.id || "");
  } catch (error) {
    toast(error.message, true);
  } finally {
    if (element.isConnected) element.disabled = false;
  }
});
document.addEventListener("click", (event) => {
  for (const menu of document.querySelectorAll(
    "details.account-menu[open], details.tabs-more[open]",
  ))
    if (!menu.contains(event.target) || event.target.closest(".menu a"))
      menu.open = false;
});
// 在地址搜索框里按回车是搜索，不是提交整个表单。
document.addEventListener("keydown", (event) => {
  if (event.key !== "Enter" || !event.target.matches?.("[data-place-query]"))
    return;
  event.preventDefault();
  handlers["place-search"](event.target.dataset.placeQuery).catch((error) =>
    toast(error.message, true),
  );
});
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  for (const menu of document.querySelectorAll(
    "details.account-menu[open], details.tabs-more[open]",
  )) {
    menu.open = false;
    menu.querySelector("summary").focus();
  }
});
// Uploaded photos can be withheld by permission; fall back to the stock picture.
document.addEventListener(
  "error",
  (event) => {
    const image = event.target;
    if (!(image instanceof HTMLImageElement)) return;
    const fallback = image.dataset.fallback;
    if (fallback) {
      delete image.dataset.fallback;
      image.src = fallback;
      image.alt = "";
      image.insertAdjacentHTML(
        "afterend",
        '<span class="stock-note">类别示意图</span>',
      );
    } else image.classList.add("broken");
  },
  true,
);
document.addEventListener("change", (event) => {
  if (event.target.id === "campus-filter") {
    state.campus = event.target.value;
    showMarket();
  }
  if (event.target.form?.id === "dialog-form") updateConditional();
  if (event.target.type === "file") {
    const input = event.target,
      form = input.form,
      preview = $(`[data-preview="${input.name}"]`, form),
      files = [...input.files];
    form.fileTasks ??= {};
    const task = (async () => {
      if (files.length > 5) throw new Error("附件最多 5 个");
      for (const file of files)
        if (file.size > 10 * 1024 * 1024)
          throw new Error("单个照片或证明文件不能超过 10MB");
      const result = [];
      for (const file of files)
        result.push(await uploadFile(await encodeImage(file)));
      return result;
    })();
    form.fileTasks[input.name] = task;
    preview.textContent = "正在处理并上传附件…";
    task
      .then((data) => {
        if (form.fileTasks[input.name] === task)
          preview.innerHTML = `${gallery(data)}<p class="kept-note">本次选择了 ${data.length} 个，保存后生效。<button type="button" class="btn link" data-action="reset-files" data-id="${input.name}">撤销本次选择</button></p>`;
      })
      .catch((error) => {
        if (form.fileTasks[input.name] === task)
          preview.textContent = error.message;
      });
  }
});
document.addEventListener("input", (event) => {
  if (event.target.id === "site-search") {
    state.query = event.target.value;
    clearTimeout(state.searchTimer);
    if (state.view === "market") state.searchTimer = setTimeout(render, 200);
  }
});
async function collectForm(form, event) {
  const data = Object.fromEntries(new FormData(form));
  for (const name of ["categories", "staffIds", "donationIds"])
    if (form.querySelector(`[name="${name}"]`))
      data[name] = [...form.querySelectorAll(`[name="${name}"]:checked`)].map(
        (e) => e.value,
      );
  for (const input of form.querySelectorAll('input[type="checkbox"]'))
    if (!["categories", "staffIds", "donationIds"].includes(input.name))
      data[input.name] = input.checked;
  for (const input of form.querySelectorAll('input[type="datetime-local"]'))
    if (input.value) data[input.name] = new Date(input.value).toISOString();
  for (const input of form.querySelectorAll('input[type="file"]'))
    data[input.name] = form.fileTasks?.[input.name]
      ? await form.fileTasks[input.name]
      : state.existingFiles?.[input.name] || [];
  if (form.id === "dialog-form") {
    form.requestKey ??= crypto.randomUUID();
    data.requestKey = form.requestKey;
    data.draft = event.submitter?.value === "draft";
  }
  return data;
}
document.addEventListener("submit", async (event) => {
  const form = event.target;
  if (form.id === "search-form") {
    event.preventDefault();
    clearTimeout(state.searchTimer);
    state.query = form.querySelector("#site-search").value;
    showMarket();
    return;
  }
  if (
    !["auth-form", "dialog-form", "settings-form", "report-filter"].includes(
      form.id,
    )
  )
    return;
  event.preventDefault();
  const submit = event.submitter;
  const error = $(".form-error", form);
  if (error) error.textContent = "";
  if (submit) submit.disabled = true;
  try {
    const handler = state.formHandler,
      data = await collectForm(form, event);
    if (form.id === "auth-form") {
      if (state.authMode === "register") {
        const created = await api("/register", "POST", data);
        // 人工核验：账号要等学校通过后才能登录，这里只告知申请已收到。
        if (created.pending) return handlers["registration-pending"](created);
      }
      await api("/login", "POST", data);
      state.view = "overview";
      state.filter = "全部";
      state.query = "";
      state.campus = "全部校区";
      history.replaceState(null, "", "#overview");
      await refresh();
      closeDialog();
      render();
      window.scrollTo(0, 0);
      toast(`欢迎，${state.boot.user.name}`);
    } else if (form.id === "dialog-form") {
      if (
        form.isConnected &&
        $("#dialog").open &&
        handler === state.formHandler
      )
        await handler(data);
    } else if (form.id === "settings-form") {
      data.rules = state.boot.categories.map((category, index) => ({
        category,
        basis: form.elements["basis_" + index].value,
        rate: form.elements["rate_" + index].value,
      }));
      await api("/settings", "PUT", data);
      await refresh();
      render();
      toast("新积分规则版本已生效");
    } else if (form.id === "report-filter") {
      state.reportFilter = {
        from: form.elements.from.value,
        to: form.elements.to.value,
        institutionId: data.institutionId,
      };
      const query = new URLSearchParams(
        Object.entries(data).filter(([k, v]) => v),
      );
      state.stats = await api("/stats?" + query);
      render();
    }
  } catch (failure) {
    if (form.isConnected && error) error.textContent = failure.message;
    else toast(failure.message, true);
  } finally {
    if (submit) submit.disabled = false;
  }
});
window.addEventListener("hashchange", () => {
  if (state.boot && location.hash !== "#main") {
    state.view = location.hash.slice(1) || "overview";
    state.filter = "全部";
    if (!state.keepSearch) state.query = "";
    state.keepSearch = false;
    render();
    window.scrollTo(0, 0);
  }
});
$("#dialog").addEventListener("close", () => {
  state.formHandler = null;
  state.dialogRefresh = null;
});
$("#dialog").addEventListener("click", (event) => {
  if (event.target === $("#dialog")) {
    const rect = event.target.getBoundingClientRect();
    if (
      event.clientX < rect.left ||
      event.clientX > rect.right ||
      event.clientY < rect.top ||
      event.clientY > rect.bottom
    )
      closeDialog();
  }
});
let refreshing = false;
setInterval(async () => {
  if (
    !state.boot ||
    refreshing ||
    document.hidden ||
    state.formHandler ||
    document.activeElement?.closest("#settings-form, #report-filter") ||
    document.querySelector(
      "details.account-menu[open], details.tabs-more[open]",
    )
  )
    return;
  refreshing = true;
  try {
    const update = await api("/updates");
    if (!state.boot) return;
    if (update.version !== state.boot.version) {
      const scroll = window.scrollY,
        dialogScroll = $("#dialog").scrollTop,
        dialog = state.dialogRefresh;
      await refresh();
      render();
      window.scrollTo(0, scroll);
      if (dialog && $("#dialog").open) {
        await dialog();
        $("#dialog").scrollTop = dialogScroll;
      }
    } else if (update.unreadNotifications !== state.boot.unreadNotifications) {
      state.boot.unreadNotifications = update.unreadNotifications;
      render();
      if (state.dialogRefresh && $("#dialog").open) await state.dialogRefresh();
    }
  } catch (error) {
    if (state.boot) toast("同步暂时中断，可稍后刷新。", true);
  } finally {
    refreshing = false;
  }
}, 3000);
async function init() {
  try {
    await restoreWindowSession();
    const health = await api("/health");
    state.demo = health.demo;
    state.registration = health.registration;
    // 首页的回收点地图不需要登录；取不到也不影响其他内容。
    state.publicMap = await api("/map").catch(() => null);
    setMapConfig(state.publicMap);
    await refresh();
    state.view = location.hash.slice(1) || "overview";
    render();
  } catch (error) {
    if (error.message === "请先登录") {
      state.boot = null;
      render();
    } else
      $("#app").innerHTML =
        `<main class="connection-error"><h1>暂时无法连接济续用</h1><p>${escape(error.message)}</p><p>请确认应用和 MySQL 均已启动，再刷新页面。</p><a class="btn primary" href="/">重新连接</a></main>`;
  }
}
window.addEventListener("pageshow", (event) => {
  if (event.persisted) location.reload();
});
init();
