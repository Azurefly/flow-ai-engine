import { createHash } from "node:crypto";
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { migrate } from "drizzle-orm/mysql2/migrator";

if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
const connection = await mysql.createConnection(process.env.DATABASE_URL);
try {
  const [[{ schemaName }]] = await connection.query("SELECT DATABASE() AS schemaName");
  if (!schemaName) throw new Error("Migration requires a selected database");
  const lockName = "flow-migrate-" + createHash("sha256").update(schemaName).digest("hex").slice(0, 48);
  const [[{ acquired }]] = await connection.execute("SELECT GET_LOCK(?, 120) AS acquired", [lockName]);
  if (acquired !== 1) throw new Error("Another migration still owns the database lock");
  await migrate(drizzle(connection), { migrationsFolder: "drizzle" });
  console.log("数据库迁移完成");
} finally {
  await connection.end();
}
