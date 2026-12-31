import mysql from "mysql2/promise";
import { randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import { resolve, sep } from "node:path";
import assert from "node:assert/strict";
import { createApp } from "../server/http.mjs";
import { LOCAL_DB_URL } from "../server/db.mjs";

export const PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAHgAAABQCAIAAABd+SbeAAAAqElEQVR4nO3QAQkAIADAMKNbxBj2s4XCHTzA2Vh76kLj+cEngQbdCjToVqBBtwINuhVo0K1Ag24FGnQr0KBbgQbdCjToVqBBtwINuhVo0K1Ag24FGnQr0KBbgQbdCjToVqBBtwINuhVo0K1Ag24FGnQr0KBbgQbdCjToVqBBtwINuhVo0K1Ag24FGnQr0KBbgQbdCjToVqBBtwINuhVo0K1Ag24FGnSrA5GXRv2ZXk8VAAAAAElFTkSuQmCC";
export const bytes = Buffer.from(PNG.split(",")[1], "base64");
export async function fixture(t, options = {}) {
  const original = new URL(process.env.TEST_DATABASE_URL || LOCAL_DB_URL),
    dbName = "jixuyong_test_" + randomUUID().replaceAll("-", "");
  const admin = await mysql.createConnection(original.toString());
  await admin.query(
    `CREATE DATABASE \`${dbName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
  );
  const target = new URL(original);
  target.pathname = "/" + dbName;
  const root = resolve(".local/tests"),
    directory = resolve(root, dbName);
  await mkdir(directory, { recursive: true });
  let app;
  t.after(async () => {
    if (app) await app.close();
    assert.match(dbName, /^jixuyong_test_[a-f0-9]{32}$/);
    await admin.query(`DROP DATABASE \`${dbName}\``);
    await admin.end();
    assert.ok(directory.startsWith(root + sep));
    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  });
  let time = new Date("2026-10-19T02:00:00.000Z");
  app = await createApp({
    databaseUrl: target.toString(),
    uploadsDirectory: directory,
    clock: () => time,
    ...options,
  });
  const { service: s, db } = app,
    users = Object.fromEntries(
      (await db.all("SELECT * FROM users")).map((u) => [u.username, u]),
    );
  const donationInput = {
    title: "大学教材",
    category: "书籍教材",
    quantity: 2,
    description: "内页完整，可继续使用",
    photos: [],
    preference: "优先共享",
    campus: "四平路校区",
  };
  const appointment = {
    method: "上门回收",
    campus: "四平路校区",
    appointment: "2026-10-20T02:00:00.000Z",
    location: "大学生活动中心",
    contact: "站内联系",
  };
  const newDonation = () => s.createDonation(users.student, donationInput);
  const collected = async () => {
    const d = await newDonation();
    await s.donationAction(users.student, d.id, "book", appointment);
    await s.donationAction(users.school, d.id, "assign", { collectorId: 2 });
    await s.donationAction(users.collector, d.id, "claim");
    await s.donationAction(users.collector, d.id, "handover", {
      quantity: 2,
      weight: 1.5,
      photos: [PNG],
    });
    await s.donationAction(users.student, d.id, "confirm");
    return d;
  };
  const classified = async () => {
    const d = await collected();
    await s.donationAction(users.collector, d.id, "classify", {
      classification: "可再利用",
    });
    return d;
  };
  const published = async () => {
    const d = await classified(),
      b = await s.createBatch(users.school, {
        title: "教材共享批次",
        route: "公益",
        requirements: "内页完整且可再使用",
        donationIds: [d.id],
      });
    await s.batchAction(users.school, b.id, "publish");
    return { d, b };
  };
  const received = async () => {
    const f = await published();
    await s.batchAction(users.partner, f.b.id, "claim");
    await s.batchAction(users.partner, f.b.id, "receive", { quantity: 2 });
    return f;
  };
  const resultInput = {
    progress: "completed",
    quantity: 2,
    processTime: time.toISOString(),
    method: "共享",
    result: "已整理为完好共享教材",
    proofs: [PNG],
    stockState: "in_stock",
    usable: true,
    inventoryQuantity: 2,
  };
  const processed = async () => {
    const f = await received();
    await s.batchAction(users.partner, f.b.id, "process", resultInput);
    const r = await db.get("SELECT * FROM process_results WHERE batch_id=?", [
      f.b.id,
    ]);
    await s.reviewResult(users.school, r.id, {
      status: "approved",
      reason: "清单及证明核对一致",
    });
    return { ...f, r };
  };
  const listingInput = {
    title: "共享教材",
    category: "书籍教材",
    description: "可继续使用的教材",
    photos: [PNG],
    quantity: 2,
    points: 20,
    campus: "四平路校区",
    pickup: "公益服务站",
    condition: "八成新且内页完整",
    pickupStart: time.toISOString(),
    pickupEnd: "2026-10-25T02:00:00.000Z",
    perPersonLimit: 2,
    stockState: "in_stock",
    usable: true,
  };
  const listed = async () => {
    const f = await processed();
    const l = await s.createListing(users.partner, {
      ...listingInput,
      batchId: f.b.id,
    });
    await s.reviewListing(users.school, l.id, {
      status: "approved",
      reason: "物品在库且完好",
    });
    return { ...f, l };
  };
  await new Promise((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  async function request(path, method = "GET", body, cookie, headers = {}) {
    const response = await fetch(base + path, {
      method,
      headers: {
        ...(body ? { "Content-Type": "application/json" } : {}),
        ...(cookie ? { cookie } : {}),
        ...headers,
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const contentType = response.headers.get("content-type") || "";
    const result = contentType.includes("json")
      ? await response.json()
      : await response.text();
    return { response, result };
  }
  async function auth(username = "student") {
    const { response, result } = await request("/api/login", "POST", {
      username,
      password: "JxyDemo2026!",
    });
    assert.equal(response.status, 200, result.error?.message);
    return response.headers.get("set-cookie").split(";")[0];
  }
  return {
    app,
    s,
    db,
    users,
    newDonation,
    donationInput,
    appointment,
    collected,
    classified,
    published,
    received,
    resultInput,
    processed,
    listingInput,
    listed,
    base,
    request,
    auth,
    advance: (hours) => (time = new Date(time.getTime() + hours * 3600000)),
    databaseUrl: target.toString(),
  };
}
