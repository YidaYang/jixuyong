import test from "node:test";
import assert from "node:assert/strict";
import mysql from "mysql2/promise";
import { randomUUID, createHash } from "node:crypto";
import { copyFile, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fixture } from "./helpers.mjs";
import { openDatabase, LOCAL_DB_URL } from "../server/db.mjs";
import { backupDatabase, restoreDatabase } from "../server/backup.mjs";
import { migrateLegacy } from "../server/migrate-legacy.mjs";
import { createFiles } from "../server/files.mjs";
import { createService } from "../server/service.mjs";
import { legacyFixture } from "./legacy-fixture.mjs";

async function target(t) {
  const address = new URL(process.env.TEST_DATABASE_URL || LOCAL_DB_URL),
    name = "jixuyong_test_" + randomUUID().replaceAll("-", "");
  const admin = await mysql.createConnection(address.toString());
  await admin.query(`CREATE DATABASE \`${name}\` CHARACTER SET utf8mb4`);
  address.pathname = "/" + name;
  t.after(async () => {
    assert.match(name, /^jixuyong_test_[a-f0-9]{32}$/);
    await admin.query(`DROP DATABASE \`${name}\``);
    await admin.end();
  });
  return address.toString();
}
test("新预约失败回滚时，之前到期的预约仍完成解冻和库存释放", async (t) => {
  const f = await fixture(t);
  const { l } = await f.listed();
  const user = f.users.student2;
  const reservation = await f.s.reserve(user, {
    listingId: l.id,
    quantity: 1,
  });
  const service = await createService(f.db, f.app.files, {
    clock: () => new Date(reservation.expires_at),
  });
  const input = { listingId: l.id, quantity: l.total + 1 };
  await assert.rejects(
    () =>
      service.write(user, "reserve", [input], {
        key: "failed-reservation-after-expiry",
        route: "POST /api/reservations",
        input,
      }),
    { status: 409, code: "OUT_OF_STOCK" },
  );
  const record = await f.db.get("SELECT status FROM reservations WHERE id=?", [
    reservation.id,
  ]);
  assert.equal(record.status, "expired");
  const stock = await f.db.get("SELECT * FROM listings WHERE id=?", [l.id]);
  assert.deepEqual([stock.total, stock.available, stock.reserved], [2, 2, 0]);
  const release = await f.db.get("SELECT delta FROM ledger WHERE source=?", [
    `reservation:${reservation.id}:release`,
  ]);
  assert.deepEqual(release, { delta: 0 });
  assert.equal((await f.db.get("SELECT COUNT(*) AS n FROM idempotency")).n, 0);
});
test("并发读取合并到期扫描，并在越过截止时间后刷新库存和积分", async (t) => {
  const f = await fixture(t);
  const user = f.users.student;
  const reservation = await f.s.reserve(user, { listingId: 1, quantity: 1 });
  await f.newDonation();
  let clock = new Date(Date.parse(reservation.expires_at) - 1);
  const scanStarted = Promise.withResolvers();
  const resumeScan = Promise.withResolvers();
  const cutoffs = [];
  const db = {
    ...f.db,
    async all(sql, args) {
      if (sql.includes("expires_at<=?")) {
        cutoffs.push(args[0]);
        if (cutoffs.length === 1) {
          scanStarted.resolve();
          await resumeScan.promise;
        }
      }
      return f.db.all(sql, args);
    },
  };
  const service = await createService(db, f.app.files, { clock: () => clock });
  const beforeDeadline = clock.toISOString();
  const initial = [service.bootstrap(user), service.listings(user)];
  await scanStarted.promise;
  assert.deepEqual(cutoffs, [beforeDeadline]);
  clock = new Date(reservation.expires_at);
  const reads = Promise.all([
    ...initial,
    service.bootstrap(user),
    service.listings(user),
    service.reservations(user),
  ]);
  resumeScan.resolve();
  const [, , dashboard, listings, reservations] = await reads;
  assert.deepEqual(cutoffs, [beforeDeadline, reservation.expires_at]);
  assert.deepEqual(dashboard.my, { donations: 1, pending: 1, reservations: 0 });
  assert.equal(dashboard.frozen, 0);
  assert.equal(listings.find((listing) => listing.id === 1).available, 12);
  assert.equal(reservations[0].status, "expired");
});
test("数据库与上传文件一致备份，空库恢复后数量、摘要、冻结和审计一致", async (t) => {
  const f = await fixture(t),
    item = await f.listed();
  await f.s.reserve(f.users.student, { listingId: item.l.id, quantity: 1 });
  const appointment = await f.newDonation();
  await f.s.donationAction(
    f.users.student,
    appointment.id,
    "book",
    f.appointment,
  );
  await f.s.donationAction(f.users.school, appointment.id, "assign", {
    collectorId: f.users.collector.id,
  });
  await f.s.donationAction(f.users.student, appointment.id, "cancel", {
    reason: "调整回收计划",
  });
  const snapshot = await backupDatabase({
    db: f.db,
    uploadsDirectory: f.app.files.root,
    destination: join(f.app.files.root, "backups"),
  });
  const databaseUrl = await target(t),
    uploads = join(f.app.files.root, "restored");
  const result = await restoreDatabase({
    databaseUrl,
    source: snapshot.directory,
    uploadsDirectory: uploads,
  });
  assert.ok(result.files >= 3);
  const db = await openDatabase(databaseUrl);
  t.after(() => db.close());
  for (const [name, count] of Object.entries(snapshot.tables))
    assert.equal(
      (await db.get("SELECT COUNT(*) AS n FROM `" + name + "`")).n,
      count,
      name,
    );
  const service = await createService(
    db,
    createFiles(db, { directory: uploads }),
    { clock: () => new Date(f.s.now()) },
  );
  const ledger = await service.ledger(f.users.student);
  assert.equal(ledger.frozen, 20);
  assert.equal(ledger.balance, 120);
  const inbox = await service.inbox(f.users.collector);
  assert.equal(inbox.unread, 1);
  assert.equal(inbox.items[0].donation_id, appointment.id);
  const file = await db.get("SELECT * FROM files LIMIT 1");
  assert.deepEqual(
    await readFile(join(uploads, file.path)),
    await readFile(join(f.app.files.root, file.path)),
  );
  await assert.rejects(
    () =>
      restoreDatabase({
        databaseUrl,
        source: snapshot.directory,
        uploadsDirectory: uploads,
      }),
    /必须为空/,
  );
});
test("备份附件被改动时拒绝恢复，不写入任何业务数据", async (t) => {
  const f = await fixture(t);
  await f.classified();
  const snapshot = await backupDatabase({
    db: f.db,
    uploadsDirectory: f.app.files.root,
    destination: join(f.app.files.root, "backups"),
  });
  const manifest = JSON.parse(
    await readFile(join(snapshot.directory, "manifest.json")),
  );
  await writeFile(
    join(snapshot.directory, "files", manifest.files[0].path),
    "tampered",
  );
  const databaseUrl = await target(t);
  await assert.rejects(
    () =>
      restoreDatabase({
        databaseUrl,
        source: snapshot.directory,
        uploadsDirectory: join(f.app.files.root, "restore"),
      }),
    /校验失败/,
  );
  const db = await openDatabase(databaseUrl);
  assert.equal((await db.get("SELECT COUNT(*) AS n FROM users")).n, 0);
  await db.close();
});
test("旧版快照可恢复，新增通知表由应用初始化", async (t) => {
  const f = await fixture(t);
  const backup = await backupDatabase({
    db: f.db,
    uploadsDirectory: f.app.files.root,
    destination: join(f.app.files.root, "backups"),
  });
  const path = join(backup.directory, "manifest.json");
  const manifest = JSON.parse(await readFile(path, "utf8"));
  manifest.schema =
    "2ac4ba8acf17d1140cff60c566557e2c05125fb71bbd9b79056ba571c269a816";
  delete manifest.tables.notifications;
  await writeFile(path, JSON.stringify(manifest));
  const databaseUrl = await target(t);
  await restoreDatabase({
    databaseUrl,
    source: backup.directory,
    uploadsDirectory: join(f.app.files.root, "restored"),
  });
  const db = await openDatabase(databaseUrl);
  t.after(() => db.close());
  assert.equal((await db.get("SELECT COUNT(*) AS n FROM users")).n, 6);
  assert.equal((await db.get("SELECT COUNT(*) AS n FROM notifications")).n, 0);
});
test("加入地图前的快照可恢复，新增的列和位置表由应用初始化", async (t) => {
  const f = await fixture(t);
  const backup = await backupDatabase({
    db: f.db,
    uploadsDirectory: f.app.files.root,
    destination: join(f.app.files.root, "backups"),
  });
  const path = join(backup.directory, "manifest.json");
  const manifest = JSON.parse(await readFile(path, "utf8"));
  manifest.schema =
    "4dc5d69a8f63725796387bbe34a49beb678bf8643a60f75b7a31da81029ab6dc";
  delete manifest.tables.collector_positions;
  for (const table of ["collection_points", "donations", "listings"])
    for (const row of manifest.tables[table])
      for (const column of ["lat", "lng", "departed_at", "arrived_at"])
        delete row[column];
  await writeFile(path, JSON.stringify(manifest));
  const databaseUrl = await target(t);
  await restoreDatabase({
    databaseUrl,
    source: backup.directory,
    uploadsDirectory: join(f.app.files.root, "restored"),
  });
  const db = await openDatabase(databaseUrl);
  t.after(() => db.close());
  assert.equal((await db.get("SELECT COUNT(*) AS n FROM users")).n, 6);
  assert.equal(
    (await db.get("SELECT lat FROM collection_points WHERE id=1")).lat,
    null,
  );
});
test("v0.1 SQLite 只读迁移：账号、历史、待审核结果和预扣转冻结均保留", async (t) => {
  const f = await fixture(t),
    source = join(f.app.files.root, "legacy.sqlite");
  legacyFixture(source, f.users);
  const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
  const before = digest(await readFile(source));
  const old = new DatabaseSync(source, { readOnly: true }),
    expected = old
      .prepare("SELECT SUM(delta) AS n FROM ledger WHERE user_id=1")
      .get().n;
  old.close();
  const databaseUrl = await target(t),
    uploadsDirectory = join(f.app.files.root, "migrated");
  const report = await migrateLegacy({ source, databaseUrl, uploadsDirectory });
  assert.equal(report.counts.users, 6);
  assert.equal(report.counts.donations, 2);
  assert.equal(digest(await readFile(source)), before);
  const db = await openDatabase(databaseUrl);
  t.after(() => db.close());
  const service = await createService(
    db,
    createFiles(db, { directory: uploadsDirectory }),
    { clock: () => new Date(f.s.now()) },
  );
  const ledger = await service.ledger(f.users.student);
  assert.equal(ledger.balance, expected);
  assert.equal(ledger.frozen, 20);
  assert.equal(
    (await db.get("SELECT status FROM donations WHERE id=2")).status,
    "voided",
  );
  assert.equal(
    (await db.get("SELECT active FROM institution_profiles WHERE user_id=3"))
      .active,
    0,
  );
  assert.equal(
    (await db.get("SELECT status FROM process_results LIMIT 1")).status,
    "pending",
  );
  assert.equal((await db.get("SELECT COUNT(*) AS n FROM sessions")).n, 0);
  await assert.rejects(
    () => migrateLegacy({ source, databaseUrl, uploadsDirectory }),
    /必须为空/,
  );
});
