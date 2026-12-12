import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { RowDataPacket } from "mysql2";
import { getSharedPool } from "./db";
import { collectOrphanDataflowFiles } from "./dataflow-artifact-store";
import { startAssistantWorker, stopAssistantWorker } from "./assistant-job-worker";
import { getWorkflowWorkerStatus, startWorkflowWorker, stopWorkflowWorker } from "./workflow-worker";

type WorkerStatus = ReturnType<typeof getWorkflowWorkerStatus>;
const buildId = () => process.env.BUILD_ID || process.env.BUILD_SHA || process.env.GIT_SHA || "not-injected";

export async function effectiveWorkerStatus(): Promise<WorkerStatus> {
  const local = getWorkflowWorkerStatus();
  if (process.env.FLOW_PROCESS_ROLE !== "web") return local;
  const [rows] = await getSharedPool().execute<RowDataPacket[]>(
    `SELECT statusJson FROM worker_heartbeat
      WHERE buildId=? AND updatedAt >= UTC_TIMESTAMP(3) - INTERVAL 30 SECOND
      ORDER BY (JSON_UNQUOTE(JSON_EXTRACT(statusJson,'$.started'))='true') DESC, updatedAt DESC LIMIT 1`,
    [buildId()]
  );
  return rows[0]?.statusJson ?? local;
}

export async function startStandaloneWorker() {
  const pool = getSharedPool();
  const id = randomUUID();
  let lastPublished = 0;
  let pending: Promise<void> | undefined;
  startWorkflowWorker();
  startAssistantWorker(true);
  async function publish() {
    const status = getWorkflowWorkerStatus();
    await pool.execute(
      "INSERT INTO worker_heartbeat (id,buildId,statusJson,updatedAt) VALUES (?,?,?,UTC_TIMESTAMP(3)) ON DUPLICATE KEY UPDATE statusJson=VALUES(statusJson),updatedAt=VALUES(updatedAt)",
      [id, buildId(), JSON.stringify(status)]
    );
    if (status.started) lastPublished = Date.now();
  }
  await pool.query("DELETE FROM worker_heartbeat WHERE updatedAt < UTC_TIMESTAMP(3) - INTERVAL 1 DAY");
  await publish();
  let cleanup: Promise<void> | undefined;
  const collect = () => {
    cleanup ??= collectOrphanDataflowFiles(async artifactId => {
      const [rows] = await pool.execute<RowDataPacket[]>("SELECT id FROM dataflow_dataset_artifact WHERE id=? LIMIT 1", [artifactId]);
      return rows.length > 0;
    }).catch(error => console.error("Artifact cleanup failed", error.code ?? error.name)).finally(() => { cleanup = undefined; });
  };
  collect();
  const daily = setInterval(collect, 24 * 60 * 60 * 1000);
  const pulse = setInterval(() => {
    pending ??= publish().catch(error => console.error("Worker heartbeat failed", error.code ?? error.name)).finally(() => { pending = undefined; });
  }, 5000);
  const probe = createServer((req, res) => {
    const ready = Date.now() - lastPublished < 30000;
    res.writeHead(req.url !== "/readyz" ? 404 : ready ? 200 : 503, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ready }));
  });
  probe.listen(Number(process.env.WORKER_HEALTH_PORT || 3001), "127.0.0.1");
  return async () => {
    clearInterval(daily);
    clearInterval(pulse);
    probe.close();
    // Stop claiming immediately. The process supervisor sets the shutdown
    // deadline, so keep the shared pool available to every in-flight receipt.
    await Promise.all([pending, cleanup, stopWorkflowWorker(Infinity), stopAssistantWorker()]);
    await pool.execute("DELETE FROM worker_heartbeat WHERE id=?", [id]);
  };
}
