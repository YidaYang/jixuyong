import { migrateLegacy } from "../server/migrate-legacy.mjs";
if (!process.env.DATABASE_URL || !process.argv[2])
  throw new Error(
    "设置空库 DATABASE_URL 和 UPLOADS_DIR，然后 npm run migrate:sqlite -- <旧SQLite文件>",
  );
console.log(
  JSON.stringify(
    await migrateLegacy({
      source: process.argv[2],
      databaseUrl: process.env.DATABASE_URL,
      uploadsDirectory: process.env.UPLOADS_DIR,
    }),
    null,
    2,
  ),
);
