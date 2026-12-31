import { AppError } from "./auth.mjs";
import { clean, coordinates, CAMPUS_CENTERS } from "./domain.mjs";

const DEFAULT_GEOCODER = "https://nominatim.openstreetmap.org";
const UNAVAILABLE =
  "地址搜索暂时不可用。已填内容不受影响，可以直接在地图上点一下选位置，再继续提交";
// 地址搜索配置。GEOCODER_URL 留空用 OpenStreetMap 的 Nominatim；设为 none 关闭搜索。
export function geocoderSettings(env = process.env) {
  const raw = clean(env.GEOCODER_URL ?? DEFAULT_GEOCODER),
    url = /^(none|off|0)$/i.test(raw) ? "" : raw || DEFAULT_GEOCODER;
  if (url) {
    let address;
    try {
      address = new URL(url);
    } catch {
      throw new Error("GEOCODER_URL 不是有效的网址");
    }
    if (!["https:", "http:"].includes(address.protocol))
      throw new Error("GEOCODER_URL 必须以 http(s):// 开头");
  }
  return {
    url: url.replace(/\/+$/, ""),
    userAgent: clean(env.GEOCODER_USER_AGENT || "jixuyong-campus-reuse/0.3"),
  };
}
// 把 Nominatim 的一条结果整理成页面要用的样子。
function place(row) {
  const lat = Number(row.lat),
    lng = Number(row.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  const parts = clean(row.display_name)
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part && part !== "中国" && !/^\d{6}$/.test(part));
  const name = clean(row.name) || parts[0] || "未命名地点";
  return {
    name: name.slice(0, 80),
    // Nominatim 由小到大排列，中文地址习惯由大到小。
    address: parts
      .filter((part) => part !== name)
      .reverse()
      .join("")
      .slice(0, 160),
    lat: Math.round(lat * 1e6) / 1e6,
    lng: Math.round(lng * 1e6) / 1e6,
  };
}
// 地址搜索由服务器代为请求：页面不直连第三方，也便于限速和缓存。
export function createPlaces({
  url = "",
  userAgent = "jixuyong-campus-reuse/0.3",
  fetcher = globalThis.fetch,
  clock = () => new Date(),
} = {}) {
  const cache = new Map(),
    usage = new Map();
  let queue = Promise.resolve(),
    lastCall = 0;
  const remember = (key, value) => {
    cache.set(key, { value, until: clock().getTime() + 3600000 });
    if (cache.size > 300) cache.delete(cache.keys().next().value);
    return value;
  };
  const recall = (key) => {
    const hit = cache.get(key);
    return hit && hit.until > clock().getTime() ? hit.value : undefined;
  };
  function allow(userId) {
    const time = clock().getTime(),
      entry = usage.get(userId),
      next = entry && entry.until > time ? entry : { n: 0, until: time + 300000 };
    usage.set(userId, next);
    if (++next.n > 40) throw new AppError("搜索太频繁，请稍后再试", 429);
    if (usage.size > 5000)
      for (const [key, value] of usage) if (value.until < time) usage.delete(key);
  }
  // 上游服务要求每秒最多一次请求：排队并留出间隔。
  const upstream = (path) =>
    (queue = queue
      .catch(() => {})
      .then(async () => {
        const wait = lastCall + 1100 - Date.now();
        if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
        lastCall = Date.now();
        let response;
        try {
          response = await fetcher(url + path, {
            headers: { "User-Agent": userAgent, Accept: "application/json" },
            signal: AbortSignal.timeout(7000),
          });
        } catch {
          throw new AppError(UNAVAILABLE, 502);
        }
        if (!response.ok) throw new AppError(UNAVAILABLE, 502);
        // 上游维护时可能返回一张网页而不是数据。
        try {
          return await response.json();
        } catch {
          throw new AppError(UNAVAILABLE, 502);
        }
      }));
  return {
    enabled: !!url,
    async find(user, query = {}) {
      if (!url) return { enabled: false, items: [] };
      const reverse = query.lat !== undefined || query.lng !== undefined;
      if (reverse) {
        const spot = coordinates(query, "位置");
        if (spot.lat === null) throw new AppError("缺少位置");
        const key = `r:${spot.lat.toFixed(4)},${spot.lng.toFixed(4)}`,
          cached = recall(key);
        if (cached) return cached;
        allow(user.id);
        const row = await upstream(
          `/reverse?format=jsonv2&zoom=18&accept-language=zh-CN&lat=${spot.lat}&lon=${spot.lng}`,
        );
        const found = row && !row.error ? place(row) : null;
        return remember(key, { enabled: true, items: found ? [found] : [] });
      }
      const q = clean(query.q).replace(/\s+/g, " ");
      if (q.length < 2 || q.length > 60)
        throw new AppError("请输入 2–60 个字的地址或地点名称");
      const center = CAMPUS_CENTERS[query.campus] || CAMPUS_CENTERS["四平路校区"],
        key = `s:${q}|${center[0]},${center[1]}`,
        cached = recall(key);
      if (cached) return cached;
      allow(user.id);
      // 以所选校区为中心优先返回附近结果，但不排除更远的地点。
      const box = [center[1] - 0.25, center[0] + 0.25, center[1] + 0.25, center[0] - 0.25]
        .map((n) => n.toFixed(4))
        .join(",");
      const rows = await upstream(
        `/search?format=jsonv2&limit=6&accept-language=zh-CN&countrycodes=cn&viewbox=${box}&q=${encodeURIComponent(q)}`,
      );
      return remember(key, {
        enabled: true,
        items: (Array.isArray(rows) ? rows : []).map(place).filter(Boolean),
      });
    },
  };
}
