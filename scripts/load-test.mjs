import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { writeFile, mkdir } from "node:fs/promises";
import { fixture, PNG } from "../tests/helpers.mjs";
import { issueSession } from "../server/auth.mjs";
const cleanups = [];
const f = await fixture({ after: (fn) => cleanups.unshift(fn) });
try {
  const hash = f.users.student.password,
    now = f.s.now();
  for (let n = 7; n <= 500; n++)
    await f.db.run(
      "INSERT INTO users(id,username,password,name,role,campus,approved,created_at) VALUES(?,?,?,?,?,?,?,?)",
      [
        n,
        "load_" + n,
        hash,
        "负载测试" + n,
        n <= 16 ? "collector" : "member",
        "四平路校区",
        1,
        now,
      ],
    );
  const members = await f.db.all(
      "SELECT * FROM users WHERE role='member' LIMIT 40",
    ),
    collectors = await f.db.all(
      "SELECT * FROM users WHERE role='collector' ORDER BY id LIMIT 10",
    );
  const identities = [...members, ...collectors],
    cookies = [];
  for (const u of identities) {
    const s = await issueSession(f.db, u, now);
    cookies.push("jxy_session=" + s.token);
  }
  const operations = [];
  for (let i = 0; i < 100; i++)
    operations.push(
      (async () => {
        const index = i % 50,
          path =
            identities[index].role === "collector"
              ? "/api/donations"
              : i % 2
                ? "/api/bootstrap"
                : "/api/listings",
          start = performance.now();
        const r = await fetch(f.base + path, {
          headers: { cookie: cookies[index] },
        });
        await r.arrayBuffer();
        assert.equal(r.status, 200);
        return performance.now() - start;
      })(),
    );
  const times = (await Promise.all(operations)).sort((a, b) => a - b),
    tasks = [];
  for (let i = 0; i < 10; i++) {
    const d = await f.newDonation();
    await f.s.donationAction(f.users.student, d.id, "book", f.appointment);
    await f.s.donationAction(f.users.school, d.id, "assign", {
      collectorId: collectors[i].id,
    });
    await f.s.donationAction(collectors[i], d.id, "claim");
    tasks.push({ d, collector: collectors[i], cookie: cookies[40 + i] });
  }
  const writes = await Promise.all(
    tasks.map(async (task) => {
      const start = performance.now();
      const r = await f.request(
        `/api/donations/${task.d.id}/handover`,
        "POST",
        { quantity: 2, weight: 1.5, photos: [PNG] },
        task.cookie,
      );
      assert.equal(r.response.status, 200, r.result.error?.message);
      return performance.now() - start;
    }),
  );
  const assets = [
      "/",
      "/app.js",
      "/core.js",
      "/views.js",
      "/forms.js",
      "/icons.js",
      "/styles.css",
    ],
    start = performance.now();
  await Promise.all(
    assets.map(async (p) => {
      const r = await fetch(f.base + p);
      assert.equal(r.status, 200);
      await r.arrayBuffer();
    }),
  );
  const report = {
    at: new Date().toISOString(),
    environment: {
      node: process.version,
      database: (await f.db.get("SELECT VERSION() AS v")).v,
      transport: "localhost HTTP，真实 MySQL，独立测试库",
    },
    accounts: 500,
    onlineSessions: identities.length,
    onlineCollectors: collectors.length,
    simultaneousQueries: 100,
    queriesMs: {
      median: +times[49].toFixed(2),
      p95: +times[94].toFixed(2),
      max: +times[99].toFixed(2),
    },
    simultaneousCollectorWrites: 10,
    collectorWritesMs: { max: +Math.max(...writes).toFixed(2) },
    initialAssetTransferMs: +(performance.now() - start).toFixed(2),
    thresholds: {
      queryUnder1000ms: times[99] <= 1000,
      writeUnder1000ms: Math.max(...writes) <= 1000,
      assetTransferUnder3000ms: performance.now() - start <= 3000,
    },
    limitations: "本机 HTTP 压测；非真实校园网络、浏览器渲染或长期可用率验收。",
  };
  await mkdir("docs", { recursive: true });
  await writeFile(
    "docs/load-test.json",
    JSON.stringify(report, null, 2) + "\n",
  );
  console.log(JSON.stringify(report, null, 2));
  assert.ok(Object.values(report.thresholds).every(Boolean));
} finally {
  for (const cleanup of cleanups) await cleanup();
}
