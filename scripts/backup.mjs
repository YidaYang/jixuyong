import { openDatabase } from "../server/db.mjs";
import { backupDatabase } from "../server/backup.mjs";
const db = await openDatabase();
try {
  console.log(
    JSON.stringify(
      await backupDatabase({
        db,
        uploadsDirectory: process.env.UPLOADS_DIR,
        destination: process.env.BACKUP_DIR,
      }),
      null,
      2,
    ),
  );
} finally {
  await db.close();
}
