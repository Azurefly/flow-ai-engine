import { randomUUID } from "node:crypto";
import mysql from "mysql2/promise";
import { getSharedPool } from "./db";
import {
  executePreparedWorkflowRun,
  deliverDurableChildTerminal,
  markWorkflowRunFailed,
  reconcileDueWorkflowWaits,
  reconcileDueWorkflowTaskSchedules,
  reconcileWorkflowContinuations,
  submitWorkflowRun as persistWorkflowRun,
  WorkflowExecutionInjectedCrash,
  type WorkflowCheckpoint,
} from "./workflow-engine";
import { notifyOwner } from "./_core/notification";
import {
  queueDueNativeDataflowsOnce,
  runDataflowJobOnce,
  runDataSourceTestJobOnce,
} from "./p2-service";

type JsonRecord = Record<string, unknown>;

type ClaimedJob = {
  id: string;
  runId: string;
  leaseToken: string;
  attempt: number;
  maxAttempts: number;
  checkpoint: WorkflowCheckpoint;
};

type ClaimedOutboxEvent = {
  id: string;
  eventType: string;
  attempt: number;
  maxAttempts: number;
  leaseToken: string;
  payload: JsonRecord;
};

const workerId = `${process.pid}-${randomUUID().slice(0, 8)}`;
const pollIntervalMs = Math.max(
  200,
  Number(process.env.WORKFLOW_WORKER_POLL_MS ?? 1000)
);
const leaseSeconds = Math.max(
  30,
  Number(process.env.WORKFLOW_WORKER_LEASE_SECONDS ?? 120)
);
const configuredConcurrency = Number(
  process.env.WORKFLOW_WORKER_CONCURRENCY ?? 4
);
const workerConcurrency = Number.isInteger(configuredConcurrency)
  ? Math.min(8, Math.max(1, configuredConcurrency))
  : 4;
let timer: ReturnType<typeof setInterval> | undefined;
let manualWorkflow = false;
let workflowDispatching = false;
let workflowWakePending = false;
const activeWorkflowLeases = new Set<string>();
let outboxProcessing = false;
let dataflowProcessing = false;
let activeDataflows = 0;
let sourceTestProcessing = false;
let stopping = false;
let lastMaintenanceAt = 0;

const state = {
  workerId,
  started: false,
  lastPollAt: null as string | null,
  lastSuccessAt: null as string | null,
  lastError: null as string | null,
  processedJobs: 0,
};

export type WorkflowWorkerFaultPoint = "after_execute_before_complete";

class WorkflowWorkerInjectedCrash extends Error {
  constructor(point: WorkflowWorkerFaultPoint) {
    super(`Injected workflow worker crash at ${point}`);
    this.name = "WorkflowWorkerInjectedCrash";
  }
}

export function injectWorkflowWorkerFault(point: WorkflowWorkerFaultPoint) {
  if (
    process.env.NODE_ENV === "test" &&
    process.env.WORKFLOW_WORKER_FAULT_POINT === point
  )
    throw new WorkflowWorkerInjectedCrash(point);
}

function db() {
  return getSharedPool();
}

function parseJson<T>(value: unknown, fallback: T): T {
  if (value && typeof value === "object") return value as T;
  if (typeof value !== "string") return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

export function retryDelayMs(attempt: number) {
  return Math.min(60_000, 1000 * 2 ** Math.max(0, attempt - 1));
}

export function outboxRetryDelaySeconds(attempt: number) {
  return Math.min(3600, 5 * 2 ** Math.max(0, attempt - 1));
}

export function getWorkflowWorkerStatus() {
  return {
    ...state,
    processing: anyChannelProcessing(),
    channels: {
      workflow: workflowBusy(),
      dataflow: dataflowProcessing || activeDataflows > 0,
      sourceTest: sourceTestProcessing,
    },
    concurrency: { workflow: workerConcurrency, dataflow: workerConcurrency, sourceTest: 1 },
  };
}

function workflowBusy() {
  return manualWorkflow || workflowDispatching || outboxProcessing || activeWorkflowLeases.size > 0;
}

function anyChannelProcessing() {
  return workflowBusy() || dataflowProcessing || activeDataflows > 0 || sourceTestProcessing;
}

// A manual poll remains exclusive. Background polls reserve one slot each,
// including while the database claim is in flight.
export async function runDataflowWorkerOnce() {
  if (dataflowProcessing || activeDataflows > 0) return false;
  dataflowProcessing = true;
  try {
    return await runDataflowJobOnce();
  } finally {
    dataflowProcessing = false;
  }
}

async function runDataflowSlot() {
  if (dataflowProcessing) return false;
  if (activeDataflows >= workerConcurrency) return false;
  activeDataflows++;
  try {
    return await runDataflowJobOnce();
  } finally {
    activeDataflows--;
  }
}

export async function runSourceTestWorkerOnce() {
  if (sourceTestProcessing) return false;
  sourceTestProcessing = true;
  try {
    return await runDataSourceTestJobOnce();
  } finally {
    sourceTestProcessing = false;
  }
}

async function claimNextJob(): Promise<ClaimedJob | null> {
  const connection = await db().getConnection();
  try {
    // Queue claims need current rows, not a stable range snapshot. Keep record
    // locks for lease ownership without gap locks on the moving status index.
    // This applies to the next transaction only; pooled sessions keep their default.
    await connection.query("SET TRANSACTION ISOLATION LEVEL READ COMMITTED");
    await connection.beginTransaction();
    const [rows] = await connection.query<mysql.RowDataPacket[]>(
      `SELECT j.id,j.runId,j.attempt,j.maxAttempts,j.checkpointJson
         FROM workflow_run_job j
         JOIN workflow_run r ON r.id=j.runId
        WHERE j.attempt < j.maxAttempts
          AND r.status IN ('queued','running','waiting')
          AND (r.executionLockToken IS NULL OR r.executionLockExpiresAt<NOW())
          AND ((j.status='queued' AND j.availableAt<=NOW())
            OR (j.status='leased' AND j.leaseExpiresAt<NOW()))
        ORDER BY j.availableAt ASC,j.createdAt ASC
        LIMIT 1 FOR UPDATE SKIP LOCKED`
    );
    const row = rows[0];
    if (!row) {
      await connection.commit();
      return null;
    }
    const leaseToken = randomUUID().replaceAll("-", "").slice(0, 48);
    const [claimed] = await connection.query<mysql.ResultSetHeader>(
      `UPDATE workflow_run_job
          SET status='leased',attempt=attempt+1,leaseToken=?,leaseExpiresAt=DATE_ADD(NOW(),INTERVAL ? SECOND),workerId=?,lastErrorJson=NULL
        WHERE id=? AND ((status='queued' AND availableAt<=NOW()) OR (status='leased' AND leaseExpiresAt<NOW()))`,
      [leaseToken, leaseSeconds, workerId, row.id]
    );
    if (!claimed.affectedRows) {
      await connection.rollback();
      return null;
    }
    const [leasedRun] = await connection.query<mysql.ResultSetHeader>(
      `UPDATE workflow_run
          SET status='running',startedAt=COALESCE(startedAt,NOW()),executionLockToken=?,executionLockExpiresAt=DATE_ADD(NOW(),INTERVAL ? SECOND)
        WHERE id=? AND status IN ('queued','running','waiting')
          AND (executionLockToken IS NULL OR executionLockExpiresAt<NOW())`,
      [leaseToken, leaseSeconds, row.runId]
    );
    if (!leasedRun.affectedRows) {
      await connection.rollback();
      return null;
    }
    await connection.commit();
    return {
      id: String(row.id),
      runId: String(row.runId),
      leaseToken,
      attempt: Number(row.attempt ?? 0) + 1,
      maxAttempts: Number(row.maxAttempts ?? 3),
      checkpoint: parseJson<WorkflowCheckpoint>(row.checkpointJson, {
        queue: [],
        context: {},
      }),
    };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function claimNextOutboxEvent(): Promise<ClaimedOutboxEvent | null> {
  const connection = await db().getConnection();
  try {
    await connection.beginTransaction();
    const [rows] = await connection.query<mysql.RowDataPacket[]>(
      `SELECT id,eventType,attempt,maxAttempts,payloadJson
         FROM workflow_outbox_event
        WHERE attempt < maxAttempts
          AND ((status='queued' AND availableAt<=NOW())
            OR (status='leased' AND leaseExpiresAt<NOW()))
        ORDER BY availableAt ASC,createdAt ASC
        LIMIT 1 FOR UPDATE SKIP LOCKED`
    );
    const row = rows[0];
    if (!row) {
      await connection.commit();
      return null;
    }
    const leaseToken = randomUUID().replaceAll("-", "").slice(0, 48);
    const [claimed] = await connection.query<mysql.ResultSetHeader>(
      `UPDATE workflow_outbox_event
          SET status='leased',attempt=attempt+1,leaseToken=?,leaseExpiresAt=DATE_ADD(NOW(),INTERVAL ? SECOND),lastErrorJson=NULL
        WHERE id=? AND ((status='queued' AND availableAt<=NOW()) OR (status='leased' AND leaseExpiresAt<NOW()))`,
      [leaseToken, leaseSeconds, row.id]
    );
    if (!claimed.affectedRows) {
      await connection.rollback();
      return null;
    }
    await connection.commit();
    return {
      id: String(row.id),
      eventType: String(row.eventType),
      attempt: Number(row.attempt ?? 0) + 1,
      maxAttempts: Number(row.maxAttempts ?? 8),
      leaseToken,
      payload: parseJson<JsonRecord>(row.payloadJson, {}),
    };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function completeOutboxEvent(event: ClaimedOutboxEvent) {
  const [completed] = await db().query<mysql.ResultSetHeader>(
    `UPDATE workflow_outbox_event
        SET status='delivered',leaseToken=NULL,leaseExpiresAt=NULL,deliveredAt=NOW()
      WHERE id=? AND status='leased' AND leaseToken=?`,
    [event.id, event.leaseToken]
  );
  if (!completed.affectedRows) throw new Error("Outbox 事件完成时租约已失效。");
}

async function failOutboxEvent(event: ClaimedOutboxEvent, error: unknown) {
  const details = {
    message: error instanceof Error ? error.message : String(error),
  };
  const connection = await db().getConnection();
  try {
    await connection.beginTransaction();
    const retryable = event.attempt < event.maxAttempts;
    const delaySeconds = outboxRetryDelaySeconds(event.attempt);
    const [updated] = await connection.query<mysql.ResultSetHeader>(
      `UPDATE workflow_outbox_event
          SET status=?,lastErrorJson=?,availableAt=IF(?='queued',DATE_ADD(NOW(),INTERVAL ? SECOND),availableAt),leaseToken=NULL,leaseExpiresAt=NULL
        WHERE id=? AND status='leased' AND leaseToken=?`,
      [
        retryable ? "queued" : "failed",
        JSON.stringify(details),
        retryable ? "queued" : "failed",
        delaySeconds,
        event.id,
        event.leaseToken,
      ]
    );
    if (!updated.affectedRows)
      throw new Error("Outbox 事件重试排队时租约已失效。");
    await connection.commit();
  } catch (releaseError) {
    await connection.rollback();
    throw releaseError;
  } finally {
    connection.release();
  }
}

async function dispatchWorkflowOutboxOnce() {
  const event = await claimNextOutboxEvent();
  if (!event) return false;
  try {
    if (event.eventType === "workflow.run.failed.notification") {
      const title = String(event.payload.title ?? "").trim();
      const content = String(event.payload.content ?? "").trim();
      if (!title || !content)
        throw new Error("Outbox 通知事件缺少标题或内容。");
      if (!(await notifyOwner({ title, content })))
        throw new Error("通知服务未接受 Outbox 事件。");
    } else if (event.eventType === "workflow.child.terminal") {
      await deliverDurableChildTerminal(String(event.payload.waitId), String(event.payload.childRunId));
    } else if (event.eventType !== "workflow.state.changed") {
      throw new Error(`不支持的 Outbox 事件类型：${event.eventType}`);
    }
    await completeOutboxEvent(event);
  } catch (error) {
    state.lastError = error instanceof Error ? error.message : String(error);
    await failOutboxEvent(event, error);
  }
  return true;
}

async function renewLease(job: ClaimedJob) {
  const [renewed] = await db().query<mysql.ResultSetHeader>(
    `UPDATE workflow_run_job j JOIN workflow_run r ON r.id=j.runId
        SET j.leaseExpiresAt=DATE_ADD(NOW(),INTERVAL ? SECOND),
            r.executionLockExpiresAt=DATE_ADD(NOW(),INTERVAL ? SECOND)
      WHERE j.id=? AND j.leaseToken=? AND j.status='leased' AND r.executionLockToken=?`,
    [leaseSeconds, leaseSeconds, job.id, job.leaseToken, job.leaseToken]
  );
  if (!renewed.affectedRows)
    throw new Error("无法续租工作流任务，当前执行已失去所有权。");
}

async function saveCheckpoint(job: ClaimedJob, checkpoint: WorkflowCheckpoint) {
  const connection = await db().getConnection();
  try {
    await connection.beginTransaction();
    const [ownedRows] = await connection.query<mysql.RowDataPacket[]>(
      `SELECT j.id
         FROM workflow_run_job j
         JOIN workflow_run r ON r.id=j.runId
        WHERE j.id=? AND j.status='leased' AND j.leaseToken=?
          AND r.id=? AND r.status='running' AND r.executionLockToken=?
        FOR UPDATE`,
      [job.id, job.leaseToken, job.runId, job.leaseToken]
    );
    if (!ownedRows[0])
      throw new Error("工作流任务租约已失效，Checkpoint 未写入。");
    await connection.query(
      "UPDATE workflow_run_job SET checkpointJson=? WHERE id=? AND status='leased' AND leaseToken=?",
      [JSON.stringify(checkpoint), job.id, job.leaseToken]
    );
    await connection.query(
      "UPDATE workflow_run SET contextJson=? WHERE id=? AND executionLockToken=? AND status='running'",
      [JSON.stringify(checkpoint.context), job.runId, job.leaseToken]
    );
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function completeJob(job: ClaimedJob, result: unknown) {
  const connection = await db().getConnection();
  try {
    await connection.beginTransaction();
    const [completed] = await connection.query<mysql.ResultSetHeader>(
      `UPDATE workflow_run_job
          SET status='completed',resultJson=?,leaseToken=NULL,leaseExpiresAt=NULL,finishedAt=NOW()
        WHERE id=? AND status='leased' AND leaseToken=?`,
      [JSON.stringify(result), job.id, job.leaseToken]
    );
    if (!completed.affectedRows)
      throw new Error("工作流任务完成时租约已失效。");
    await connection.query(
      "UPDATE workflow_run SET executionLockToken=NULL,executionLockExpiresAt=NULL WHERE id=? AND executionLockToken=?",
      [job.runId, job.leaseToken]
    );
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

/**
 * Fails expired final attempts atomically without blocking unrelated jobs.
 */
export async function reconcileExhaustedWorkflowJobs() {
  const [rows] = await db().query<mysql.RowDataPacket[]>(
    `SELECT j.id,j.runId,j.leaseToken FROM workflow_run_job j JOIN workflow_run r ON r.id=j.runId
      WHERE j.status='leased' AND j.leaseExpiresAt<NOW() AND j.attempt>=j.maxAttempts
        AND r.status IN ('queued','running','waiting') AND r.executionLockToken=j.leaseToken
      ORDER BY j.leaseExpiresAt,j.id LIMIT 50`
  );
  let recovered = 0;
  for (const row of rows) {
    try {
      if (
        await markWorkflowRunFailed(
          String(row.runId),
          new Error("工作流任务租约已到期且重试次数耗尽，运行已停止。"),
          String(row.leaseToken),
          String(row.id)
        )
      )
        recovered += 1;
    } catch (error) {
      state.lastError = `耗尽任务 ${String(row.id)} 收敛失败：${error instanceof Error ? error.message : String(error)}`;
    }
  }
  return recovered;
}
export async function reconcileTerminalWorkflowJobs() {
  // Terminal runs cannot be reopened. Read them without locks, then update each
  // job by primary key so this sweep never holds a job lock while requesting its run.
  // A peer may still be writing its receipt. Recheck eligibility and the same
  // lease at write time in case it was renewed after the scan.
  const recoverable = `(j.status='queued' OR (j.status='leased' AND
    (j.workerId=? OR j.leaseToken IS NULL OR j.leaseExpiresAt IS NULL OR j.leaseExpiresAt<NOW())))`;
  const [terminalJobs] = await db().query<mysql.RowDataPacket[]>(
    `SELECT j.id,j.leaseToken,r.status AS runStatus,CAST(r.finalOutputJson AS CHAR) AS finalOutput,CAST(r.errorJson AS CHAR) AS failure
       FROM workflow_run_job j JOIN workflow_run r ON r.id=j.runId
      WHERE ${recoverable} AND r.status IN ('success','failed','cancelled','terminated')
      ORDER BY j.id LIMIT 100`,
    [workerId]
  );
  let reconciled = 0;
  for (const job of terminalJobs) {
    // The run commits before completeJob writes its receipt. A concurrent
    // maintenance pass must leave that receipt to the local lease holder.
    if (activeWorkflowLeases.has(job.leaseToken)) continue;
    const status = job.runStatus === "success" ? "completed" : job.runStatus === "failed" ? "failed" : "cancelled";
    const [result] = await db().query<mysql.ResultSetHeader>(
      `UPDATE workflow_run_job j SET status=?,resultJson=IF(?='completed',?,resultJson),
          lastErrorJson=IF(?='failed',?,lastErrorJson),leaseToken=NULL,leaseExpiresAt=NULL,finishedAt=COALESCE(finishedAt,NOW())
        WHERE j.id=? AND j.leaseToken <=> ? AND ${recoverable}`,
      [status, status, job.finalOutput, status, job.failure, job.id, job.leaseToken, workerId]
    );
    reconciled += result.affectedRows;
  }
  return reconciled;
}

async function handleJobFailure(job: ClaimedJob, error: unknown) {
  const details = {
    message: error instanceof Error ? error.message : String(error),
  };
  if (job.attempt < job.maxAttempts) {
    const delaySeconds = Math.max(
      1,
      Math.ceil(retryDelayMs(job.attempt) / 1000)
    );
    const connection = await db().getConnection();
    try {
      await connection.beginTransaction();
      const [ownership] = await connection.query<mysql.RowDataPacket[]>(
        "SELECT status,executionLockToken FROM workflow_run WHERE id=? FOR UPDATE",
        [job.runId]
      );
      if (
        ownership[0] &&
        String(ownership[0].executionLockToken ?? "") !== job.leaseToken
      ) {
        await connection.query(
          "UPDATE workflow_run_job SET status=?,leaseToken=NULL,leaseExpiresAt=NULL,finishedAt=NOW() WHERE id=? AND status='leased' AND leaseToken=?",
          [
            String(ownership[0].status) === "waiting"
              ? "completed"
              : "cancelled",
            job.id,
            job.leaseToken,
          ]
        );
        await connection.commit();
        state.lastError = null;
        return;
      }
      const [released] = await connection.query<mysql.ResultSetHeader>(
        `UPDATE workflow_run_job j JOIN workflow_run r ON r.id=j.runId
            SET j.status='queued',j.lastErrorJson=?,j.availableAt=DATE_ADD(NOW(),INTERVAL ? SECOND),j.leaseToken=NULL,j.leaseExpiresAt=NULL,j.workerId=NULL
          WHERE j.id=? AND j.status='leased' AND j.leaseToken=? AND r.executionLockToken=?`,
        [
          JSON.stringify(details),
          delaySeconds,
          job.id,
          job.leaseToken,
          job.leaseToken,
        ]
      );
      if (!released.affectedRows)
        throw new Error("工作流重试排队时租约已失效。");
      await connection.query(
        "UPDATE workflow_run SET status='queued',errorJson=?,executionLockToken=NULL,executionLockExpiresAt=NULL WHERE id=? AND executionLockToken=?",
        [JSON.stringify(details), job.runId, job.leaseToken]
      );
      await connection.commit();
    } catch (releaseError) {
      await connection.rollback();
      throw releaseError;
    } finally {
      connection.release();
    }
    return;
  }

  await markWorkflowRunFailed(job.runId, error, job.leaseToken);
  await db().query(
    `UPDATE workflow_run_job
        SET status='failed',lastErrorJson=?,leaseToken=NULL,leaseExpiresAt=NULL,finishedAt=NOW()
      WHERE id=? AND status='leased' AND leaseToken=?`,
    [JSON.stringify(details), job.id, job.leaseToken]
  );
}

export async function processClaimedWorkflowJob(job: ClaimedJob) {
  const heartbeat = setInterval(
    () => {
      void renewLease(job).catch(error => {
        state.lastError =
          error instanceof Error ? error.message : String(error);
      });
    },
    Math.max(10_000, Math.floor((leaseSeconds * 1000) / 3))
  );
  heartbeat.unref?.();
  try {
    const result = await executePreparedWorkflowRun({
      runId: job.runId,
      leaseToken: job.leaseToken,
      checkpoint: job.checkpoint,
      onCheckpoint: checkpoint => saveCheckpoint(job, checkpoint),
    });
    injectWorkflowWorkerFault("after_execute_before_complete");
    if (result.status !== "waiting" || !result.committedChildWait) await completeJob(job, result);
    state.lastSuccessAt = new Date().toISOString();
    state.processedJobs += 1;
  } catch (error) {
    state.lastError = error instanceof Error ? error.message : String(error);
    if (
      error instanceof WorkflowWorkerInjectedCrash ||
      error instanceof WorkflowExecutionInjectedCrash
    )
      throw error;
    await handleJobFailure(job, error);
  } finally {
    clearInterval(heartbeat);
  }
}

async function maintainWorkflowQueue() {
  const waits = await reconcileDueWorkflowWaits();
  const schedules = await reconcileDueWorkflowTaskSchedules();
  await reconcileWorkflowContinuations();
  const exhausted = await reconcileExhaustedWorkflowJobs();
  const terminal = await reconcileTerminalWorkflowJobs();
  const dataflows = await queueDueNativeDataflowsOnce();
  lastMaintenanceAt = Date.now();
  return waits > 0 || schedules > 0 || exhausted > 0 || terminal > 0 || dataflows > 0;
}

// Manual callers wait for exactly one pass, including its job and any errors.
async function pollSingleWorkflow() {
  if (workflowBusy()) return { claimed: false, processed: false };
  manualWorkflow = true;
  state.lastPollAt = new Date().toISOString();
  try {
    const outbox = await dispatchWorkflowOutboxOnce();
    const maintained = await maintainWorkflowQueue();
    const job = await claimNextJob();
    if (job) await processClaimedWorkflowJob(job);
    return { claimed: !!job, processed: !!job || outbox || maintained };
  } finally {
    manualWorkflow = false;
  }
}

export async function runWorkflowWorkerOnce() {
  return (await pollSingleWorkflow()).processed;
}

export async function drainWorkflowJobs(maxJobs = 100) {
  let processed = 0;
  while (processed < maxJobs) {
    if (!(await pollSingleWorkflow()).claimed) break;
    processed += 1;
  }
  return processed;
}

function recordChannelError(name: string, error: unknown) {
  state.lastError = `${name}: ${error instanceof Error ? error.message : String(error)}`;
}

function pollWorkerChannel(name: string, poll: () => Promise<boolean>) {
  if (stopping) return;
  void poll()
    .then(processed => {
      if (processed && state.started && !stopping) {
        // Drain only the productive channel; other idle queues retain their poll cadence.
        setImmediate(() => pollWorkerChannel(name, poll)).unref();
      }
    })
    .catch(error => recordChannelError(name, error));
}

// An external notification can take much longer than a claim. Keep a single
// outbox consumer while allowing unrelated workflow jobs to start.
async function pollOutbox() {
  if (manualWorkflow || outboxProcessing) return false;
  outboxProcessing = true;
  try {
    const delivered = await dispatchWorkflowOutboxOnce();
    if (delivered && state.started) requestWorkflowDispatch();
    return delivered;
  } finally {
    outboxProcessing = false;
  }
}

async function runWorkflowSlot(job: ClaimedJob) {
  activeWorkflowLeases.add(job.leaseToken);
  try {
    await processClaimedWorkflowJob(job);
  } catch (error) {
    recordChannelError("workflow", error);
  } finally {
    activeWorkflowLeases.delete(job.leaseToken);
    if (state.started && !stopping) {
      requestWorkflowDispatch();
      pollWorkerChannel("outbox", pollOutbox);
    }
  }
}

async function fillWorkflowSlots() {
  state.lastPollAt = new Date().toISOString();
  if (Date.now() - lastMaintenanceAt >= pollIntervalMs) await maintainWorkflowQueue();

  // Only this dispatcher claims workflow leases. Each transaction commits
  // before the next claim, but execution does not hold the dispatcher.
  const available = workerConcurrency - activeWorkflowLeases.size;
  for (let index = 0; index < available && !stopping; index++) {
    const job = await claimNextJob();
    if (!job) break;
    // Even if shutdown began during the claim, finish the acquired lease.
    void runWorkflowSlot(job);
  }
}

function requestWorkflowDispatch() {
  if (stopping || manualWorkflow) return;
  if (workflowDispatching) {
    // A slot may have freed up while a claim was awaiting MySQL.
    workflowWakePending = true;
    return;
  }
  workflowDispatching = true;
  void fillWorkflowSlots()
    .catch(error => recordChannelError("workflow", error))
    .finally(() => {
      workflowDispatching = false;
      if (workflowWakePending) {
        workflowWakePending = false;
        setImmediate(requestWorkflowDispatch).unref();
      }
    });
}

function canRunWorker() {
  return process.env.FLOW_PROCESS_ROLE !== "web" && process.env.WORKFLOW_WORKER_ENABLED !== "false";
}

export function wakeWorkflowWorker() {
  if (stopping || !canRunWorker()) return;
  queueMicrotask(() => {
    if (stopping) return;
    requestWorkflowDispatch();
    pollWorkerChannel("outbox", pollOutbox);
    const available = workerConcurrency - activeDataflows;
    for (let i = 0; i < available; i++) pollWorkerChannel("dataflow", runDataflowSlot);
    pollWorkerChannel("sourceTest", runSourceTestWorkerOnce);
  });
}

export function startWorkflowWorker() {
  if (state.started || !canRunWorker() || !process.env.DATABASE_URL) return;
  stopping = false;
  state.started = true;
  timer = setInterval(() => wakeWorkflowWorker(), pollIntervalMs);
  timer.unref?.();
  wakeWorkflowWorker();
}

export async function stopWorkflowWorker(timeoutMs = 5000) {
  stopping = true;
  if (timer) clearInterval(timer);
  timer = undefined;
  state.started = false;

  const start = Date.now();
  while (anyChannelProcessing() && Date.now() - start < timeoutMs) {
    await new Promise(resolve => setTimeout(resolve, 50));
  }

  if (anyChannelProcessing())
    throw new Error("后台作业仍在执行，停止等待超时；数据库连接保持开启。");
}

export async function submitWorkflowRun(input: Parameters<typeof persistWorkflowRun>[0]) {
  const submitted = await persistWorkflowRun(input);
  wakeWorkflowWorker();
  return submitted;
}
