// 自带的瓦片地图组件：不依赖外部脚本，位置用 CSSOM 设置，符合本站的 CSP。
// 坐标一律是 WGS-84；底图若是 GCJ-02（见 MAP_TILE_COORDS），只在显示和取点时换算。
import { icon } from "./icons.js";

const TILE = 256,
  MIN_ZOOM = 4,
  MAX_ZOOM = 19,
  PI = Math.PI;
let config = {
  tiles: "",
  subdomains: "abc",
  coords: "wgs84",
  attribution: "",
  attributionUrl: "",
  campuses: {},
};
const specs = new Map(), // 名称 → 最近一次渲染给出的内容
  remembered = new Map(), // 名称 → 上次的视野，重新渲染后不跳回原位
  live = new Set();
const position = { me: null, error: "" };

export function setMapConfig(next) {
  if (next) config = { ...config, ...next };
}
export const mapConfig = () => config;
export const myPosition = () => position.me;
const filled = (v) =>
  v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v));
export const hasSpot = (o) => !!o && filled(o.lat) && filled(o.lng);
export const campusCenter = (campus) =>
  config.campuses[campus] || Object.values(config.campuses)[0] || [31.2835, 121.4978, 16];

/* ---------- 距离 ---------- */
export function distance(a, b) {
  if (!hasSpot(a) || !hasSpot(b)) return null;
  const rad = PI / 180,
    dLat = (b.lat - a.lat) * rad,
    dLng = (b.lng - a.lng) * rad,
    h =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(h));
}
export const distanceText = (meters) =>
  meters === null || meters === undefined
    ? ""
    : meters < 950
      ? `${Math.max(10, Math.round(meters / 10) * 10)} 米`
      : `${(meters / 1000).toFixed(meters < 9950 ? 1 : 0)} 公里`;
// 步行约每分钟 75 米，直线距离乘 1.3 估算实际路程。
export const walkText = (meters) =>
  meters === null || meters === undefined
    ? ""
    : `步行约 ${Math.max(1, Math.round((meters * 1.3) / 75))} 分钟`;
export const navUrl = (spot, name = "目的地") =>
  `https://uri.amap.com/marker?position=${Number(spot.lng).toFixed(6)},${Number(spot.lat).toFixed(6)}&name=${encodeURIComponent(name)}&src=jixuyong&coordinate=wgs84&callnative=1`;

/* ---------- 坐标换算 ---------- */
function gcjDelta(lat, lng) {
  const x = lng - 105,
    y = lat - 35,
    A = 6378245,
    EE = 0.006693421622965943;
  let dLat =
    -100 + 2 * x + 3 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
  dLat += ((20 * Math.sin(6 * x * PI) + 20 * Math.sin(2 * x * PI)) * 2) / 3;
  dLat += ((20 * Math.sin(y * PI) + 40 * Math.sin((y / 3) * PI)) * 2) / 3;
  dLat += ((160 * Math.sin((y / 12) * PI) + 320 * Math.sin((y * PI) / 30)) * 2) / 3;
  let dLng =
    300 + x + 2 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
  dLng += ((20 * Math.sin(6 * x * PI) + 20 * Math.sin(2 * x * PI)) * 2) / 3;
  dLng += ((20 * Math.sin(x * PI) + 40 * Math.sin((x / 3) * PI)) * 2) / 3;
  dLng += ((150 * Math.sin((x / 12) * PI) + 300 * Math.sin((x / 30) * PI)) * 2) / 3;
  const rad = (lat / 180) * PI,
    magic = 1 - EE * Math.sin(rad) ** 2,
    root = Math.sqrt(magic);
  return [
    (dLat * 180) / (((A * (1 - EE)) / (magic * root)) * PI),
    (dLng * 180) / ((A / root) * Math.cos(rad) * PI),
  ];
}
const inChina = (lat, lng) => lng > 72 && lng < 137.9 && lat > 0.8 && lat < 55.9;
// WGS-84 → 底图坐标
export function toTiles(lat, lng) {
  if (config.coords !== "gcj02" || !inChina(lat, lng)) return [lat, lng];
  const [dLat, dLng] = gcjDelta(lat, lng);
  return [lat + dLat, lng + dLng];
}
// 底图坐标 → WGS-84（迭代两次，误差在 1 米以内）
export function fromTiles(lat, lng) {
  if (config.coords !== "gcj02" || !inChina(lat, lng)) return [lat, lng];
  let wLat = lat,
    wLng = lng;
  for (let i = 0; i < 3; i++) {
    const [dLat, dLng] = gcjDelta(wLat, wLng);
    wLat = lat - dLat;
    wLng = lng - dLng;
  }
  return [wLat, wLng];
}
const project = (lat, lng, z) => {
  const size = TILE * 2 ** z,
    sin = Math.min(0.9999, Math.max(-0.9999, Math.sin((lat * PI) / 180)));
  return [
    ((lng + 180) / 360) * size,
    (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * PI)) * size,
  ];
};
const unproject = (x, y, z) => {
  const size = TILE * 2 ** z,
    n = PI - (2 * PI * y) / size;
  return [(180 / PI) * Math.atan(Math.sinh(n)), (x / size) * 360 - 180];
};

/* ---------- 声明与挂载 ---------- */
// 视图里写 mapSlot("名称", {...}) 得到占位标签，渲染后由 mountMaps 接管。
export function mapSlot(name, spec = {}, cls = "") {
  specs.set(name, spec);
  return `<div class="map ${cls}" data-map="${name}" tabindex="0" role="application" aria-label="${spec.label || "地图"}，可拖动，方向键移动，加减键缩放"></div>`;
}
export function mountMaps(root = document) {
  for (const map of live) if (!map.el.isConnected) map.destroy();
  for (const el of root.querySelectorAll("[data-map]"))
    if (!el.mapInstance) el.mapInstance = create(el, el.dataset.map);
}
export const mapOf = (name) =>
  [...live].find((m) => m.name === name && m.el.isConnected);

function create(el, name) {
  const spec = specs.get(name) || {},
    markers = (spec.markers || []).filter(hasSpot),
    saved = remembered.get(name),
    form = el.closest("form");
  el.innerHTML = `<div class="map-tiles"></div><svg class="map-route" aria-hidden="true"><polyline fill="none"/></svg><div class="map-pins"></div><div class="map-controls"><button type="button" data-zoom="1" aria-label="放大">${icon("plus")}</button><button type="button" data-zoom="-1" aria-label="缩小">${icon("minus")}</button><button type="button" data-locate aria-label="定位到我的位置">${icon("locate")}</button></div>${config.attribution ? (config.attributionUrl ? `<a class="map-credit" href="${config.attributionUrl}" target="_blank" rel="noopener">${config.attribution}</a>` : `<span class="map-credit">${config.attribution}</span>`) : ""}<p class="map-note" hidden></p><div class="map-card" hidden></div>${spec.pick ? `<p class="map-hint">${spec.pickHint || "点一下地图标出位置"}</p>` : ""}`;
  const tilesLayer = el.querySelector(".map-tiles"),
    pinsLayer = el.querySelector(".map-pins"),
    route = el.querySelector(".map-route polyline"),
    note = el.querySelector(".map-note"),
    card = el.querySelector(".map-card"),
    tiles = new Map();
  let lat,
    lng,
    zoom,
    loaded = 0,
    failed = 0,
    selected =
      spec.selected ??
      (saved && saved.key === (spec.viewKey ?? "") ? saved.selected : null) ??
      null,
    picked = null;
  const showNote = (text) => {
    note.textContent = text;
    note.hidden = !text;
  };
  if (!config.tiles) {
    el.classList.add("no-tiles");
    showNote("未配置底图，标记之间的相对位置仍然准确。");
  }

  /* 初始视野：沿用上次的；否则框住全部标记；再否则回到校区中心 */
  const fit = (list) => {
    const points = list.filter(hasSpot).map((m) => toTiles(Number(m.lat), Number(m.lng)));
    if (!points.length) return false;
    const lats = points.map((p) => p[0]),
      lngs = points.map((p) => p[1]);
    lat = (Math.min(...lats) + Math.max(...lats)) / 2;
    lng = (Math.min(...lngs) + Math.max(...lngs)) / 2;
    zoom = spec.zoom || 17;
    if (points.length > 1) {
      const w = Math.max(160, el.clientWidth || 600) - 110,
        h = Math.max(160, el.clientHeight || 400) - 130;
      for (zoom = 18; zoom > MIN_ZOOM; zoom--) {
        const a = project(Math.max(...lats), Math.min(...lngs), zoom),
          b = project(Math.min(...lats), Math.max(...lngs), zoom);
        if (b[0] - a[0] <= w && b[1] - a[1] <= h) break;
      }
    }
    return true;
  };
  const toCampus = (campus) => {
    const [cLat, cLng, cZoom] = campusCenter(campus);
    [lat, lng] = toTiles(cLat, cLng);
    zoom = spec.zoom || cZoom || 16;
  };
  const initialPick =
    spec.pick && form && hasSpot({ lat: form.elements.lat?.value, lng: form.elements.lng?.value })
      ? { lat: Number(form.elements.lat.value), lng: Number(form.elements.lng.value) }
      : null;
  picked = initialPick;
  if (saved && saved.key === (spec.viewKey ?? ""))
    ({ lat, lng, zoom } = saved);
  else if (initialPick) fit([initialPick]);
  else if (spec.center && hasSpot(spec.center)) fit([spec.center]);
  else if (!(spec.fit !== false && fit(markers))) toCampus(spec.campus);

  /* 绘制 */
  const size = () => [el.clientWidth, el.clientHeight];
  const place = (node, x, y) => (node.style.transform = `translate3d(${Math.round(x)}px,${Math.round(y)}px,0)`);
  const toScreen = (mLat, mLng) => {
    const [w, h] = size(),
      [cx, cy] = project(lat, lng, zoom),
      [tLat, tLng] = toTiles(Number(mLat), Number(mLng)),
      [x, y] = project(tLat, tLng, zoom);
    return [x - cx + w / 2, y - cy + h / 2];
  };
  const tileUrl = (x, y, z) =>
    config.tiles
      .replace("{s}", config.subdomains[(x + y) % config.subdomains.length])
      .replace("{z}", z)
      .replace("{x}", x)
      .replace("{y}", y);
  function drawTiles() {
    const [w, h] = size();
    if (!w || !h) return;
    const [cx, cy] = project(lat, lng, zoom),
      count = 2 ** zoom,
      left = cx - w / 2,
      top = cy - h / 2;
    el.style.backgroundPosition = `${Math.round(-left)}px ${Math.round(-top)}px`;
    if (!config.tiles) return;
    const wanted = new Set();
    for (let ty = Math.floor(top / TILE); ty <= Math.floor((top + h) / TILE); ty++)
      for (let tx = Math.floor(left / TILE); tx <= Math.floor((left + w) / TILE); tx++) {
        if (ty < 0 || ty >= count) continue;
        const key = `${zoom}/${tx}/${ty}`;
        wanted.add(key);
        let img = tiles.get(key);
        if (!img) {
          img = new Image();
          img.alt = "";
          img.draggable = false;
          img.decoding = "async";
          // 只带来源站点（不带路径），满足底图服务对 Referer 的要求。
          img.referrerPolicy = "strict-origin-when-cross-origin";
          img.addEventListener("load", () => {
            loaded++;
            img.classList.add("ready");
            if (failed && el.classList.contains("no-tiles")) {
              el.classList.remove("no-tiles");
              showNote("");
            }
          });
          img.addEventListener("error", () => {
            failed++;
            img.remove();
            if (!loaded) {
              el.classList.add("no-tiles");
              showNote("底图没有加载出来（网络不通或底图服务不可用），标记位置仍然准确。");
            }
          });
          img.src = tileUrl(((tx % count) + count) % count, ty, zoom);
          tiles.set(key, img);
          tilesLayer.append(img);
        }
        place(img, tx * TILE - left, ty * TILE - top);
      }
    for (const [key, img] of tiles)
      if (!wanted.has(key)) {
        img.remove();
        tiles.delete(key);
      }
  }
  const pins = [];
  function buildPins() {
    pinsLayer.innerHTML = "";
    pins.length = 0;
    const add = (m, index) => {
      const node = document.createElement(m.card || m.action || m.select ? "button" : "span");
      if (node.tagName === "BUTTON") node.type = "button";
      node.className = `map-pin ${m.kind || "point"}${m.dim ? " dim" : ""}`;
      node.innerHTML = `<span class="map-pin-shape">${m.text ?? ""}</span>${m.label ? `<span class="map-pin-label"></span>` : ""}`;
      if (m.label) {
        node.querySelector(".map-pin-label").textContent = m.label;
        node.setAttribute("aria-label", m.label);
      }
      if (m.action) {
        node.dataset.action = m.action;
        node.dataset.id = m.id ?? "";
      }
      node.dataset.index = index;
      pinsLayer.append(node);
      pins.push({ m, node });
    };
    markers.forEach(add);
    if (picked) add({ ...picked, kind: "picked", label: spec.pickLabel || "已标记的位置" }, -1);
    if (position.me) add({ ...position.me, kind: "me", label: "我的位置" }, -2);
    mark();
  }
  const keyOf = (m) => m.key ?? m.id ?? null;
  function mark() {
    for (const { m, node } of pins)
      node.classList.toggle("selected", selected !== null && keyOf(m) === selected);
  }
  function drawPins() {
    for (const { m, node } of pins) place(node, ...toScreen(m.lat, m.lng));
    const line = (spec.route || []).filter(hasSpot);
    route.setAttribute(
      "points",
      line.length > 1 ? line.map((m) => toScreen(m.lat, m.lng).map(Math.round).join(",")).join(" ") : "",
    );
  }
  let frame = 0;
  function draw() {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (!el.isConnected) return;
      drawTiles();
      drawPins();
      remember();
    });
  }
  function remember() {
    remembered.set(name, { lat, lng, zoom, key: spec.viewKey ?? "", selected });
  }
  function moveBy(dx, dy) {
    const [cx, cy] = project(lat, lng, zoom);
    [lat, lng] = unproject(cx + dx, cy + dy, zoom);
    lat = Math.max(-84, Math.min(84, lat));
    draw();
  }
  function zoomBy(step, at) {
    const next = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom + step));
    if (next === zoom) return;
    const [w, h] = size(),
      [ox, oy] = at || [w / 2, h / 2],
      [cx, cy] = project(lat, lng, zoom),
      anchor = unproject(cx + ox - w / 2, cy + oy - h / 2, zoom),
      [ax, ay] = project(anchor[0], anchor[1], next);
    zoom = next;
    [lat, lng] = unproject(ax - ox + w / 2, ay - oy + h / 2, zoom);
    for (const img of tiles.values()) img.remove();
    tiles.clear();
    draw();
  }
  function showCard(m) {
    card.hidden = !m?.card;
    card.innerHTML = m?.card
      ? `<button type="button" class="map-card-close" aria-label="收起">${icon("close")}</button>${m.card}`
      : "";
  }
  function choose(m) {
    selected = keyOf(m);
    mark();
    showCard(m);
    remember();
    if (m.select && form?.elements[m.select.name]) {
      const control = form.elements[m.select.name];
      control.value = m.select.value;
      for (const [field, value] of Object.entries(m.select.fill || {}))
        if (form.elements[field]) form.elements[field].value = value;
      control.dispatchEvent(new Event("change", { bubbles: true }));
    }
    spec.onSelect?.(m);
  }
  // how：click（点地图）、locate（定位）、search（搜索结果）。
  function setPick(spot, how = "click", recenter = false) {
    picked = {
      lat: Math.round(Number(spot.lat) * 1e6) / 1e6,
      lng: Math.round(Number(spot.lng) * 1e6) / 1e6,
    };
    if (form?.elements.lat) {
      form.elements.lat.value = picked.lat;
      form.elements.lng.value = picked.lng;
    }
    if (recenter) {
      [lat, lng] = toTiles(picked.lat, picked.lng);
      zoom = Math.max(zoom, 17);
    }
    selected = null;
    buildPins();
    el.classList.add("has-pick");
    draw();
    spec.onPick?.(picked, how);
  }
  function pickAt(x, y) {
    const [w, h] = size(),
      [cx, cy] = project(lat, lng, zoom),
      t = unproject(cx + x - w / 2, cy + y - h / 2, zoom),
      [pLat, pLng] = fromTiles(t[0], t[1]);
    setPick({ lat: pLat, lng: pLng });
  }

  /* 交互 */
  const pointers = new Map();
  let drag = null,
    pinch = 0;
  el.addEventListener("pointerdown", (event) => {
    if (event.target.closest(".map-controls,.map-card,.map-credit")) return;
    if (event.button) return;
    pointers.set(event.pointerId, [event.clientX, event.clientY]);
    drag = { x: event.clientX, y: event.clientY, moved: 0, pin: event.target.closest(".map-pin") };
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinch = Math.hypot(a[0] - b[0], a[1] - b[1]);
    }
  });
  el.addEventListener("pointermove", (event) => {
    if (!pointers.has(event.pointerId) || !drag) return;
    pointers.set(event.pointerId, [event.clientX, event.clientY]);
    if (pointers.size === 2 && pinch) {
      const [a, b] = [...pointers.values()],
        now = Math.hypot(a[0] - b[0], a[1] - b[1]);
      if (now > pinch * 1.35 || now < pinch * 0.74) {
        const box = el.getBoundingClientRect();
        zoomBy(now > pinch ? 1 : -1, [(a[0] + b[0]) / 2 - box.left, (a[1] + b[1]) / 2 - box.top]);
        pinch = now;
      }
      drag.moved = 99;
      return;
    }
    const dx = event.clientX - drag.x,
      dy = event.clientY - drag.y;
    drag.moved += Math.abs(dx) + Math.abs(dy);
    drag.x = event.clientX;
    drag.y = event.clientY;
    if (drag.moved > 4) {
      // 拖动开始后才捕获指针：单纯点击标记时，click 仍然落在标记上。
      if (!el.classList.contains("dragging")) el.setPointerCapture?.(event.pointerId);
      el.classList.add("dragging");
      moveBy(-dx, -dy);
    }
  });
  const release = (event) => {
    if (!pointers.has(event.pointerId)) return;
    pointers.delete(event.pointerId);
    el.classList.remove("dragging");
    const finished = drag;
    if (pointers.size) return;
    drag = null;
    pinch = 0;
    if (!finished || finished.moved > 4 || event.type === "pointercancel") return;
    if (finished.pin) {
      const entry = pins.find((p) => p.node === finished.pin);
      // 带 data-action 的标记交给全站的点击处理；这里只负责选中与卡片。
      if (entry && (entry.m.card || entry.m.select)) choose(entry.m);
    } else if (spec.pick) {
      const box = el.getBoundingClientRect();
      pickAt(event.clientX - box.left, event.clientY - box.top);
    } else if (!card.hidden) {
      selected = null;
      mark();
      showCard(null);
      remember();
    }
  };
  el.addEventListener("pointerup", release);
  el.addEventListener("pointercancel", release);
  el.addEventListener("dblclick", (event) => {
    if (event.target.closest(".map-controls,.map-card,.map-pin") || spec.pick) return;
    const box = el.getBoundingClientRect();
    zoomBy(1, [event.clientX - box.left, event.clientY - box.top]);
  });
  let wheelAt = 0;
  el.addEventListener(
    "wheel",
    (event) => {
      if (!(spec.wheel || event.ctrlKey || event.metaKey)) return;
      event.preventDefault();
      if (performance.now() - wheelAt < 140) return;
      wheelAt = performance.now();
      const box = el.getBoundingClientRect();
      zoomBy(event.deltaY < 0 ? 1 : -1, [event.clientX - box.left, event.clientY - box.top]);
    },
    { passive: false },
  );
  el.addEventListener("keydown", (event) => {
    if (event.target !== el) return;
    const step = { ArrowLeft: [-80, 0], ArrowRight: [80, 0], ArrowUp: [0, -80], ArrowDown: [0, 80] }[event.key];
    if (step) moveBy(...step);
    else if (event.key === "+" || event.key === "=") zoomBy(1);
    else if (event.key === "-" || event.key === "_") zoomBy(-1);
    else return;
    event.preventDefault();
  });
  el.querySelector(".map-controls").addEventListener("click", (event) => {
    const control = event.target.closest("button");
    if (!control) return;
    if (control.dataset.zoom) return zoomBy(Number(control.dataset.zoom));
    locate(control);
  });
  // 键盘回车/空格触发的点击没有指针事件，在这里补上选中。
  pinsLayer.addEventListener("click", (event) => {
    if (event.detail !== 0) return;
    const entry = pins.find((p) => p.node === event.target.closest(".map-pin"));
    if (entry && (entry.m.card || entry.m.select)) choose(entry.m);
  });
  card.addEventListener("click", (event) => {
    if (event.target.closest(".map-card-close")) {
      selected = null;
      mark();
      showCard(null);
      remember();
    }
  });
  function locate(control, quiet = false) {
    if (!navigator.geolocation)
      return quiet ? null : showNote("这个浏览器不支持定位。");
    control.disabled = true;
    navigator.geolocation.getCurrentPosition(
      (result) => {
        control.disabled = false;
        position.me = {
          lat: Math.round(result.coords.latitude * 1e6) / 1e6,
          lng: Math.round(result.coords.longitude * 1e6) / 1e6,
        };
        [lat, lng] = toTiles(position.me.lat, position.me.lng);
        zoom = Math.max(zoom, 16);
        remember();
        showNote("");
        // 选点地图：定位到哪里，就把位置标在哪里。
        if (spec.pick && spec.pickOnLocate !== false && (!quiet || !picked))
          setPick(position.me, "locate", true);
        else {
          buildPins();
          draw();
        }
        spec.onLocate?.(position.me);
      },
      (error) => {
        control.disabled = false;
        showNote(
          error.code === 1
            ? spec.pick
              ? "没有定位权限。可以搜索地址，或直接在地图上点一下。"
              : "没有定位权限：请在浏览器地址栏里允许本站使用位置。"
            : spec.pick
              ? "暂时定位不到。可以搜索地址，或直接在地图上点一下。"
              : "暂时定位不到，请稍后再试。",
        );
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 },
    );
  }
  // 表单里切换校区时，把视野带到那个校区（已经标了点就不动）。
  const follow = (event) => {
    if (event.target.name === (spec.followCampus || "campus") && !picked && spec.followCampus !== false) {
      toCampus(event.target.value);
      draw();
    }
  };
  if (form && (spec.pick || spec.followCampus)) form.addEventListener("change", follow);
  // autoLocate：地图第一次可见且还没有标点时，自动取一次当前位置。
  let autoTried = false;
  const autoLocate = () => {
    if (autoTried || !spec.autoLocate || picked || !el.clientWidth) return;
    autoTried = true;
    locate(el.querySelector("[data-locate]"), true);
  };
  const observer = new ResizeObserver(() => {
    draw();
    autoLocate();
  });
  observer.observe(el);

  const map = {
    el,
    name,
    destroy() {
      observer.disconnect();
      live.delete(map);
    },
    select(key) {
      const entry = pins.find((p) => keyOf(p.m) === key);
      if (!entry) return;
      [lat, lng] = toTiles(Number(entry.m.lat), Number(entry.m.lng));
      zoom = Math.max(zoom, 16);
      choose(entry.m);
      draw();
    },
    highlight(key) {
      selected = key;
      mark();
    },
    // 新增或移动一个标记（同一个 key 只移动，不重建，位置变化有过渡动画）。
    upsert(m) {
      const entry = pins.find((p) => keyOf(p.m) === m.key);
      if (entry) {
        Object.assign(entry.m, m);
        entry.node.classList.toggle("dim", !!m.dim);
        const label = entry.node.querySelector(".map-pin-label");
        if (label && m.label) label.textContent = m.label;
      }
      else {
        markers.push(m);
        buildPins();
      }
      drawPins();
    },
    remove(key) {
      const index = markers.findIndex((m) => keyOf(m) === key);
      if (index < 0) return;
      markers.splice(index, 1);
      buildPins();
      drawPins();
    },
    setPick(spot, how = "search") {
      setPick(spot, how, true);
    },
    setRoute(list) {
      spec.route = list;
      drawPins();
    },
    frame(list) {
      if (fit(list)) draw();
    },
  };
  live.add(map);
  buildPins();
  if (selected !== null) {
    const entry = pins.find((p) => keyOf(p.m) === selected);
    if (entry?.m.card) showCard(entry.m);
    else if (!entry) selected = null;
  }
  if (picked) el.classList.add("has-pick");
  draw();
  return map;
}
