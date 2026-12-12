import { randomUUID } from "node:crypto";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { expect, it, vi } from "vitest";
import { closeSharedPool, getSharedPool } from "./db";
import type { Definition } from "./workflow-service";

const definition: Definition = {
  schemaVersion: 1,
  viewport: { x: 0, y: 0, zoom: 1 },
  settings: {},
  nodes: [
    {
      id: "start",
      type: "start",
      name: "开始",
      position: { x: 0, y: 0 },
      config: {},
    },
    {
      id: "end",
      type: "end",
      name: "结束",
      position: { x: 200, y: 0 },
      config: { resultTemplate: { ticket: "{{input.ticket}}" } },
    },
  ],
  edges: [{ id: "start-end", sourceNodeId: "start", targetNodeId: "end" }],
};

it.skipIf(!process.env.DATABASE_URL)(
  "慢流程占用一个槽位时，空闲槽能连续完成后续流程且不重复执行",
  async () => {
    vi.stubEnv("FLOW_PROCESS_ROLE", "worker");
    vi.stubEnv("WORKFLOW_WORKER_ENABLED", "true");
    vi.stubEnv("WORKFLOW_WORKER_CONCURRENCY", "2");
    // 禁止定时轮询掩盖丢失的唤醒或空闲槽不再领取的问题。
    vi.stubEnv("WORKFLOW_WORKER_POLL_MS", "30000");
    const engine = await import("./workflow-engine");
    const worker = await import("./workflow-worker");
    const db = getSharedPool();
    const workflowId = randomUUID();
    const username = `refill_${workflowId.slice(0, 12)}`;
    let release!: () => void;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    let userId: number | undefined;

    async function readRuns() {
      const [rows] = await db.query<RowDataPacket[]>(
        `SELECT r.id AS runId,j.id AS jobId,r.status AS runStatus,j.status AS jobStatus,j.attempt,
              r.executionLockToken IS NOT NULL AS locked,j.leaseToken IS NOT NULL AS leased,
              JSON_UNQUOTE(JSON_EXTRACT(r.finalOutputJson,'$.result.ticket')) AS output,
              (SELECT GROUP_CONCAT(CONCAT(n.nodeId,':',n.status) ORDER BY n.sequenceNo)
                 FROM workflow_node_run n WHERE n.runId=r.id) AS nodes
         FROM workflow_run r JOIN workflow_run_job j ON j.runId=r.id
        WHERE r.workflowId=? ORDER BY JSON_UNQUOTE(JSON_EXTRACT(r.inputJson,'$.ticket'))`,
        [workflowId]
      );
      return rows;
    }

    try {
      const [user] = await db.query<ResultSetHeader>(
        "INSERT INTO users (openId,username,name,role,status,loginMethod,lastSignedIn) VALUES (?,?,'调度测试','admin','active','internal',NOW())",
        [`test:${username}`, username]
      );
      userId = user.insertId;
      await db.query(
        "INSERT INTO workflow (id,ownerUserId,name,flowType,status,definitionVersion,definitionJson) VALUES (?,?,'空闲槽调度','control','published',1,?)",
        [workflowId, userId, JSON.stringify(definition)]
      );
      const triggeredBy = { id: userId, role: "admin" as const };
      const submit = async (ticket: string) => {
        const { runId, jobId } = await engine.submitWorkflowRun({
          workflowId,
          triggeredBy,
          workflowInput: { ticket },
          idempotencyKey: ticket,
        });
        return {
          runId,
          jobId,
          output: ticket,
          runStatus: "success",
          jobStatus: "completed",
          attempt: 1,
          locked: 0,
          leased: 0,
          nodes: "start:success,end:success",
        };
      };
      const slow = await submit("0");
      const execute = engine.executePreparedWorkflowRun;
      // 只在实际领取后拦住慢实例，放行后所有实例均由真实执行器处理。
      const executions = vi
        .spyOn(engine, "executePreparedWorkflowRun")
        .mockImplementation(async input => {
          if (input.runId === slow.runId) await gate;
          return execute(input);
        });
      worker.startWorkflowWorker();
      const poll = { timeout: 5000, interval: 25 };
      await expect
        .poll(
          () =>
            executions.mock.calls.some(([input]) => input.runId === slow.runId),
          poll
        )
        .toBe(true);
      const fast = [await submit("1"), await submit("2"), await submit("3")];
      worker.wakeWorkflowWorker();
      await expect
        .poll(readRuns, poll)
        .toEqual([
          {
            ...slow,
            runStatus: "running",
            jobStatus: "leased",
            locked: 1,
            leased: 1,
            output: null,
            nodes: null,
          },
          ...fast,
        ]);
      release();
      await expect.poll(readRuns, poll).toEqual([slow, ...fast]);
    } finally {
      release();
      await worker.stopWorkflowWorker();
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
      try {
        await db.query("DELETE FROM workflow_run_alert WHERE workflowId=?", [
          workflowId,
        ]);
        await db.query(
          "DELETE FROM workflow_outbox_event WHERE aggregateType='workflow_run' AND aggregateId IN (SELECT id FROM workflow_run WHERE workflowId=?)",
          [workflowId]
        );
        await db.query(
          "DELETE FROM workflow_node_run WHERE runId IN (SELECT id FROM workflow_run WHERE workflowId=?)",
          [workflowId]
        );
        await db.query("DELETE FROM workflow_run WHERE workflowId=?", [
          workflowId,
        ]);
        await db.query("DELETE FROM workflow WHERE id=?", [workflowId]);
        if (userId) await db.query("DELETE FROM users WHERE id=?", [userId]);
      } finally {
        await closeSharedPool();
      }
    }
  },
  25_000
);
