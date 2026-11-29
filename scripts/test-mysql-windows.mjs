import { execFile, spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { access, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import mysql from "mysql2/promise";

const root = fileURLToPath(new URL("../", import.meta.url));
const [install, ...testArgs] = process.argv.slice(2);
if (process.platform !== "win32" || !install) {
  throw new Error("请在 Windows 指定 MySQL 8.4 解压目录，例如 node scripts/test-mysql-windows.mjs D:/tools/mysql-8.4-winx64");
}
const base = await realpath(install);
const mysqld = await realpath(path.join(base, "bin", "mysqld.exe"));
const admin = await realpath(path.join(base, "bin", "mysqladmin.exe"));
const exec = promisify(execFile);
const opts = { windowsHide: true, cwd: root };
const { stdout } = await exec(mysqld, ["--no-defaults", "--version"], opts);
const version = stdout.match(/\bVer (8\.4\.\d+)\b/)?.[1];
if (!version) throw new Error("本地集成验收需要 MySQL 8.4");

async function freePort() {
  const listener = createServer();
  await new Promise((resolve, reject) => listener.once("error", reject).listen(0, "127.0.0.1", resolve));
  const port = listener.address().port;
  await new Promise((resolve, reject) => listener.close(err => err ? reject(err) : resolve()));
  return port;
}

async function runNode(args, env) {
  const proc = spawn(process.execPath, args, { ...opts, env, stdio: "inherit" });
  const code = await new Promise((resolve, reject) => {
    proc.once("error", reject);
    proc.once("exit", resolve);
  });
  if (code !== 0) throw new Error(`测试进程退出，状态 ${code}`);
}

const mysqlPath = value => value.replaceAll("\\", "/");
const tempRoot = await realpath(tmpdir());
const scratch = await mkdtemp(path.join(tempRoot, "flow-ai-mysql-"));
const data = path.join(scratch, "data");
const db = "flow_test_" + randomUUID().replaceAll("-", "").slice(0, 12);
const port = await freePort();
const password = randomBytes(32).toString("hex");
const rootPassword = randomBytes(32).toString("hex");
const bootstrap = path.join(scratch, "startup.sql");
const args = ["--no-defaults", "--basedir=" + mysqlPath(base), "--datadir=" + mysqlPath(data)];
let proc;
let exited;
let clock;
let authenticated = false;
try {
  // Initialization generates a random root password while networking is offline.
  // The startup file installs only this run's loopback credentials before accepting connections.
  const init = await new Promise(resolve => execFile(mysqld, [...args, "--initialize", "--console"], opts,
    error => resolve(!error)));
  if (!init) throw new Error("隔离数据目录初始化失败");
  await access(path.join(data, "mysql.ibd"));
  await writeFile(bootstrap, [
    `ALTER USER 'root'@'localhost' IDENTIFIED BY '${rootPassword}';`,
    `CREATE DATABASE \`${db}\` CHARACTER SET utf8mb4;`,
    `CREATE USER 'flow_test'@'127.0.0.1' IDENTIFIED BY '${password}';`,
    `GRANT ALL PRIVILEGES ON \`${db}\`.* TO 'flow_test'@'127.0.0.1';`,
  ].join("\n") + "\n", { flag: "wx" });
  // Keep the server in the process we started. Windows MySQL otherwise relays
  // startup arguments through its monitor and can lose Unicode paths.
  proc = spawn(mysqld, [...args, "--no-monitor", "--console", "--bind-address=127.0.0.1",
    "--port=" + port, "--mysqlx=OFF", "--default-time-zone=+00:00", "--secure-file-priv=NULL",
    "--innodb-buffer-pool-size=128M", "--init-file=" + mysqlPath(bootstrap)], {
    ...opts, stdio: ["ignore", "ignore", "pipe"],
  });
  let diagnostics = "", startupError = "";
  proc.stderr.on("data", chunk => { diagnostics = (diagnostics + chunk).slice(-12000); });
  proc.once("error", error => { startupError = error.code ?? error.message; });
  exited = new Promise(resolve => proc.once("close", resolve));
  const databaseDirectory = await realpath(data);
  for (let i = 0; i < 90 && proc.pid && proc.exitCode === null; i++) {
    try {
      clock = await mysql.createConnection({
        host: "127.0.0.1", port, user: "flow_test", password, database: db, connectTimeout: 1000,
      });
      const [[{ dataDirectory }]] = await clock.query("SELECT @@datadir AS dataDirectory");
      if (path.relative(databaseDirectory, await realpath(dataDirectory)) !== "") throw new Error("数据目录与本次创建的临时目录不一致");
      authenticated = true;
      break;
    } catch (error) {
      startupError = error.code ?? error.message;
      if (clock) await clock.end().catch(() => {});
      clock = undefined;
    }
    await delay(450);
  }
  await rm(bootstrap, { force: true });
  if (!authenticated) {
    const errors = diagnostics.split(/\r?\n/).filter(line => line.includes("[ERROR]")).join("\n");
    throw new Error(("未能连接和确认本次回环测试实例\n" + errors + "\n" + startupError)
      .replaceAll(password, "[redacted]").replaceAll(rootPassword, "[redacted]"));
  }
  console.log(`本机隔离数据库 MySQL ${version}，127.0.0.1:${port}/${db}`);
  const url = `mysql://flow_test:${password}@127.0.0.1:${port}/${db}`;
  const env = { ...process.env, DATABASE_URL: url, MYSQL_DATABASE: db, TZ: "UTC", NODE_ENV: "test",
    JWT_SECRET: randomBytes(32).toString("hex"), FLOW_LLM_ENCRYPTION_KEY: randomBytes(32).toString("hex"),
    DATA_CONNECTOR_ALLOWED_HOSTS: "127.0.0.1,localhost", DATA_CONNECTOR_ALLOWED_PORTS: String(port),
    FLOW_ARTIFACT_DIR: path.join(scratch, "artifacts") };
  let previous = 0, backwards = 0, samples = 0;
  let samplingError;
  const controller = new AbortController();
  const sampling = (async () => {
    while (!controller.signal.aborted) {
      const [[row]] = await clock.query("SELECT UNIX_TIMESTAMP(NOW(6)) AS dbTime");
      const current = Number(row.dbTime);
      if (current < previous) backwards++;
      previous = current;
      samples++;
      await delay(100);
    }
  })().catch(error => { samplingError = error; });
  try {
    await runNode(["scripts/migrate-db.mjs"], env);
    await runNode(["node_modules/vitest/vitest.mjs", "run", "--config", "vitest.mysql.config.ts", ...testArgs], env);
  } finally {
    controller.abort();
    await sampling;
    console.log(`MySQL 时间采样 ${samples} 次，回拨 ${backwards} 次`);
  }
  if (samplingError) throw samplingError;
  if (backwards) throw new Error("验收期间 MySQL 时钟发生回拨");
} finally {
  if (clock) await clock.end().catch(() => {});
  if (proc?.pid && proc.exitCode === null) {
    if (authenticated) await exec(admin, ["--no-defaults", "--no-login-paths", "--protocol=tcp", "-h127.0.0.1", "-P" + port, "-uroot", "shutdown"],
      { ...opts, timeout: 20000, env: { ...process.env, MYSQL_PWD: rootPassword } }).catch(() => proc.kill());
    else proc.kill();
    await exited;
  }
  if (path.dirname(await realpath(scratch)) === tempRoot && path.basename(scratch).startsWith("flow-ai-mysql-")) {
    await rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 });
  }
}
