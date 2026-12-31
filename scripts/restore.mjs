import { restoreDatabase } from "../server/backup.mjs";
if (!process.env.DATABASE_URL || !process.argv[2])
  throw new Error(
    "用法：设置空库 DATABASE_URL 和 UPLOADS_DIR，然后 npm run restore -- <备份目录>",
  );
console.log(
  JSON.stringify(
    await restoreDatabase({
      databaseUrl: process.env.DATABASE_URL,
      source: process.argv[2],
      uploadsDirectory: process.env.UPLOADS_DIR,
    }),
    null,
    2,
  ),
);
