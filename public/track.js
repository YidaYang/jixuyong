// 上门行程（像外卖配送那样）：回收员出发后上报位置，提交者在详情里看实时进度。
import { state, api, icon, escape, date } from "./core.js";
import { mapSlot, mapOf, distance, distanceText, hasSpot } from "./map.js";

const RIDE_SPEED = 4; // 米/秒，校园里骑车的大致速度
const etaText = (meters) =>
  `预计 ${Math.max(1, Math.round((meters * 1.3) / RIDE_SPEED / 60))} 分钟到`;
const clock = (value) => (value ? date(value).split(" ").pop() : "");
export const tripActive = (d) =>
  d.method === "上门回收" && d.status === "accepted";

/* ---------- 详情里的行程面板 ---------- */
export function tripPanel(d, role) {
  if (!tripActive(d)) return "";
  const spot = hasSpot(d) ? { lat: Number(d.lat), lng: Number(d.lng) } : null;
  return `<section class="track" data-track="${d.id}" data-role="${role}"><div class="track-head"><span class="track-pulse" aria-hidden="true">${icon("bike")}</span><div class="track-text"><h4 data-track-title></h4><p data-track-sub></p></div><p class="track-eta" data-track-eta></p></div><ol class="track-steps"><li class="done">${icon("check")}已接单</li><li data-step="departed">${icon("check")}已出发<small></small></li><li data-step="arrived">${icon("check")}已到达<small></small></li><li>当面交接</li></ol>${mapSlot(
    "track",
    {
      markers: spot ? [{ key: "home", ...spot, kind: "task", text: icon("home"), label: d.location }] : [],
      center: spot,
      campus: d.campus,
      zoom: 16,
      viewKey: "trip" + d.id,
      label: "上门行程地图",
    },
    "mini track-map",
  )}<p class="track-foot">${icon("user")}回收员 ${escape(d.collector_name) || "—"}${d.collector_contact ? " · " + escape(d.collector_contact) : ""}</p></section>`;
}
function paint(root, d, t) {
  const role = root.dataset.role,
    mine = role === "member",
    set = (name, text) => (root.querySelector(`[data-track-${name}]`).textContent = text),
    map = mapOf("track"),
    spot = t.destination,
    rider = t.collector,
    moving = t.departed_at && !t.arrived_at,
    // 位置超过 2 分钟没更新就不再估算到达时间；满 30 分钟服务器不再返回位置。
    stale = !!rider?.stale,
    minutesAgo = (value) =>
      Math.max(1, Math.round((Date.now() - Date.parse(value)) / 60000)),
    meters = rider && spot && !stale ? distance(rider, spot) : null;
  for (const [step, at] of [["departed", t.departed_at], ["arrived", t.arrived_at]]) {
    const item = root.querySelector(`[data-step="${step}"]`);
    item.classList.toggle("done", !!at);
    item.querySelector("small").textContent = clock(at);
  }
  root.classList.toggle("moving", !!moving);
  root.classList.toggle("arrived", !!t.arrived_at);
  set("eta", moving && meters !== null ? etaText(meters) : "");
  if (t.arrived_at) {
    set("title", mine ? "回收员已到达" : "已到达约定地点");
    set("sub", mine ? "请到约定地点当面交接，核对数量后再确认。" : "见到提交者后登记实物交接。");
  } else if (moving) {
    set("title", mine ? "回收员正在赶来" : role === "collector" ? "正在前往" : "回收员在途中");
    set(
      "sub",
      t.position_expired
        ? `已经超过 30 分钟没有收到${mine ? "回收员" : ""}的位置${t.last_seen_at ? `（最后更新于 ${clock(t.last_seen_at)}）` : ""}，${mine ? "可以直接联系回收员" : "请检查定位是否开启"}。`
        : stale
          ? `位置是 ${minutesAgo(rider.updated_at)} 分钟前的，可能已经不准。`
          : meters !== null
        ? `${mine ? "距你" : "距约定地点"}约 ${distanceText(meters)}`
        : rider
          ? "预约时没有在地图上标位置，无法估算距离。"
          : role === "collector"
            ? "还没有取到你的位置：请允许浏览器使用位置。"
            : "正在等待回收员的位置…",
    );
  } else {
    set("title", mine ? "回收员已接单" : "准备出发");
    set(
      "sub",
      mine
        ? "回收员出发后，这里会显示实时位置和预计到达时间。"
        : role === "collector"
          ? "点“出发前往”后，提交者能看到你的实时位置。"
          : "回收员出发后，这里会显示实时位置。",
    );
  }
  if (!map) return;
  if (rider && (moving || t.arrived_at)) {
    const first = !root.dataset.seen;
    map.upsert({ key: "rider", lat: rider.lat, lng: rider.lng, kind: "rider", dim: stale, text: icon("bike"), label: stale ? `${minutesAgo(rider.updated_at)} 分钟前的位置` : mine ? "回收员" : "当前位置" });
    map.setRoute(spot ? [rider, spot] : []);
    if (first) {
      root.dataset.seen = "1";
      map.frame(spot ? [rider, spot] : [rider]);
    }
  } else {
    map.remove("rider");
    map.setRoute([]);
  }
}
let watcher = 0;
export function watchTrip(d) {
  clearInterval(watcher);
  const root = document.querySelector(`[data-track="${d.id}"]`);
  if (!root) return;
  paint(root, d, {
    departed_at: d.departed_at,
    arrived_at: d.arrived_at,
    destination: hasSpot(d) ? { lat: Number(d.lat), lng: Number(d.lng) } : null,
    collector: null,
  });
  const tick = async () => {
    if (!root.isConnected) return clearInterval(watcher);
    if (document.hidden) return;
    try {
      const t = await api(`/donations/${d.id}/track`);
      if (root.isConnected) paint(root, d, t);
    } catch {
      /* 下一次再试 */
    }
  };
  tick();
  watcher = setInterval(tick, 4000);
}

/* ---------- 回收员一侧：上报位置 ---------- */
let watchId = null,
  lastSent = 0,
  lastSpot = null,
  heartbeat = 0,
  simulation = null;
const myTrips = () => {
  const me = state.boot?.user;
  return me?.role === "collector"
    ? state.donations.filter(
        (d) => d.collector_id === me.id && tripActive(d) && d.departed_at,
      )
    : [];
};
async function send(lat, lng, force = false) {
  lastSpot = { lat, lng };
  if (!force && Date.now() - lastSent < 4000) return;
  lastSent = Date.now();
  try {
    const result = await api("/position", "POST", { lat, lng });
    if (result && result.tracking === false) stopSharing();
  } catch {
    /* 网络抖动时丢一次位置没有关系 */
  }
}
export function stopSharing() {
  if (watchId !== null) navigator.geolocation.clearWatch(watchId);
  watchId = null;
  clearInterval(heartbeat);
  heartbeat = 0;
  lastSpot = null;
  if (simulation) clearInterval(simulation.timer);
  simulation = null;
}
// 每次数据刷新后调用：有进行中的行程就保持上报，没有就停。
export function syncSharing() {
  const trips = myTrips();
  if (!trips.length) return stopSharing();
  // 人停着不动时浏览器不会再报新位置：每 30 秒把最近一次位置重报一遍，
  // 这样“位置很久没更新”就只在页面关掉或断网时出现。
  if (!heartbeat)
    heartbeat = setInterval(() => {
      if (lastSpot && Date.now() - lastSent >= 25000)
        send(lastSpot.lat, lastSpot.lng, true);
    }, 30000);
  if (simulation) {
    if (!trips.some((d) => d.id === simulation.id && !d.arrived_at)) {
      clearInterval(simulation.timer);
      simulation = null;
    }
    return;
  }
  if (watchId === null && navigator.geolocation && trips.some((d) => !d.arrived_at))
    watchId = navigator.geolocation.watchPosition(
      (result) => send(result.coords.latitude, result.coords.longitude),
      () => {},
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 },
    );
}
export const currentSpot = () =>
  new Promise((resolve) => {
    if (!navigator.geolocation) return resolve(null);
    navigator.geolocation.getCurrentPosition(
      (result) => resolve({ lat: result.coords.latitude, lng: result.coords.longitude }),
      () => resolve(null),
      { enableHighAccuracy: true, timeout: 6000, maximumAge: 30000 },
    );
  });
// 仅演示模式：电脑不会移动，按“先横后纵”的折线模拟骑到约定地点，约 50 秒。
export function simulateTrip(d, from) {
  stopSharing();
  const to = hasSpot(d)
      ? { lat: Number(d.lat), lng: Number(d.lng) }
      : { lat: from.lat + 0.0022, lng: from.lng + 0.0026 },
    start = from || { lat: to.lat - 0.0031, lng: to.lng - 0.0042 },
    corner = { lat: start.lat, lng: to.lng },
    first = distance(start, corner) || 0,
    total = first + (distance(corner, to) || 0) || 1,
    steps = 25;
  let step = 0;
  const at = (ratio) => {
    const run = ratio * total;
    if (run <= first) {
      const k = first ? run / first : 1;
      return { lat: start.lat, lng: start.lng + (corner.lng - start.lng) * k };
    }
    const k = (run - first) / (total - first || 1);
    return { lat: corner.lat + (to.lat - corner.lat) * k, lng: corner.lng };
  };
  const move = () => {
    step++;
    const here = at(Math.min(0.97, step / steps));
    send(here.lat, here.lng, true);
    if (step >= steps && simulation) {
      clearInterval(simulation.timer);
      simulation.timer = 0;
    }
  };
  simulation = { id: d.id, timer: setInterval(move, 2000) };
  send(start.lat, start.lng, true);
}
