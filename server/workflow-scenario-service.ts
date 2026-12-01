import { randomUUID } from "node:crypto";
import { TRPCError } from "@trpc/server";
import type mysql from "mysql2/promise";
import type { z } from "zod";
import {
  scenarioTerminalStatus,
  type WorkflowScenarioAssertion,
  type WorkflowScenarioAssertionResult,
  type workflowScenarioSaveSchema,
  type workflowScenarioStartSchema,
} from "../shared/workflow-scenario";
import { getSharedPool } from "./db";
import { readDurableRunLinks } from "./durable-subflow-runtime";
import { getWorkflowAccess } from "./iam-service";
import { getProjectAccess, type ProjectUser } from "./project-service";
import { commitWorkflowMutation, lockWorkflowMutation } from "./workflow-mutation-transaction";
import { evaluateWorkflowScenario } from "./workflow-scenario-assertions";
import {
  readWorkflowScenarioFacts,
  recoverWorkflowScenarioRun,
  startWorkflowScenarioRun,
  workflowScenarioProjectEnabled,
} from "./workflow-scenario-execution";
import { scenarioDataflowSource } from "./workflow-scenario-policy";
import { getWorkflow } from "./workflow-service";

type SaveInput = z.infer<typeof workflowScenarioSaveSchema>;
type StartInput = z.infer<typeof workflowScenarioStartSchema>;
type StoredResult = {
  status: "passed" | "failed";
  runStatus: string | null;
  assertions: WorkflowScenarioAssertionResult[];
  error?: string;
};
type ScenarioRow = mysql.RowDataPacket & {
  id: string;
  name: string;
  revision: number;
  inputJson: string;
  assertionsJson: string;
};
type AttemptRow = mysql.RowDataPacket & {
  id: string;
  workflowId: string;
  scenarioId: string;
  scenarioName: string;
  scenarioRevision: number;
  definitionVersion: number;
  flowType: "state" | "control" | "data";
  requestedByUserId: number;
  inputJson: string;
  assertionsJson: string;
  runId: string | null;
  resultJson: string | null;
  createdAt: Date;
  liveRunStatus?: string | null;
};

type Workflow = NonNullable<Awaited<ReturnType<typeof getWorkflow>>>;

async function requireVisibleWorkflow(user: ProjectUser, workflowId: string) {
  const workflow = await getWorkflow(workflowId, user);
  if (!workflow)
    throw new TRPCError({ code: "NOT_FOUND", message: "流程不存在或无查看权限。" });
  return workflow;
}

function requireTestingProject(workflow: Workflow) {
  if (!workflow.projectId || !workflowScenarioProjectEnabled(workflow.projectId)) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "业务场景试跑只在管理员指定的独立测试项目启用。",
    });
  }
  return workflow.projectId;
}

function assertApplicable(workflow: Workflow, assertions: WorkflowScenarioAssertion[]) {
  const nodes = new Map(workflow.definition.nodes.map(node => [node.id, node]));
  for (const assertion of assertions) {
    if (((assertion.kind === "taskCount" || assertion.kind === "taskOutcome" || assertion.kind === "outputEquals") &&
         workflow.flowType === "data") ||
        (assertion.kind === "dataRowCount" && workflow.flowType !== "data")) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "该断言与当前流程类型不匹配。" });
    }
    if ("nodeId" in assertion && !nodes.has(assertion.nodeId)) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "断言引用的节点已经不存在，请重新选择节点。",
      });
    }
    if (assertion.kind === "taskOutcome" && nodes.get(assertion.nodeId)?.type !== "operate") {
      throw new TRPCError({ code: "BAD_REQUEST", message: "办理动作断言需要选择办理节点。" });
    }
  }
}

function presentScenario(row: ScenarioRow) {
  return {
    id: row.id,
    name: row.name,
    revision: row.revision,
    input: JSON.parse(row.inputJson) as Record<string, unknown>,
    assertions: JSON.parse(row.assertionsJson) as WorkflowScenarioAssertion[],
  };
}

function readResult(value: string | null): StoredResult | null {
  return value ? JSON.parse(value) as StoredResult : null;
}

function presentAttempt(
  row: AttemptRow,
  result = readResult(row.resultJson),
  runStatus = result?.runStatus ?? row.liveRunStatus ?? null
) {
  return {
    id: row.id,
    scenarioId: row.scenarioId,
    scenarioName: row.scenarioName,
    scenarioRevision: row.scenarioRevision,
    definitionVersion: row.definitionVersion,
    runId: row.runId,
    status: result?.status ?? "pending" as const,
    runStatus,
    createdAt: row.createdAt,
  };
}

async function readReviewAttempts(workflow: Workflow, definitionVersion: number, canReadDataStatus: boolean) {
  const [rows] = await getSharedPool().query<AttemptRow[]>(
    `WITH ranked AS (
       SELECT id, ROW_NUMBER() OVER (
         PARTITION BY scenarioId ORDER BY scenarioRevision DESC,createdAt DESC,id DESC
       ) AS rowOrder
       FROM workflow_test_scenario_run WHERE workflowId=? AND definitionVersion=?
     )
     SELECT a.id,a.scenarioId,a.scenarioName,a.scenarioRevision,a.definitionVersion,a.runId,
            a.createdAt,a.resultJson,a.flowType,a.assertionsJson,
            COALESCE(r.status,d.status) AS liveRunStatus
     FROM ranked
     JOIN workflow_test_scenario_run a ON a.id=ranked.id
     LEFT JOIN workflow_run r ON a.flowType<>'data' AND a.resultJson IS NULL AND r.id=a.runId
       AND r.workflowId=a.workflowId AND r.definitionVersion=a.definitionVersion AND r.flowType=a.flowType
       AND JSON_CONTAINS(r.authorizationSnapshotJson,'true','$.scenario')
     LEFT JOIN dataflow_run d ON ? AND a.flowType='data' AND a.resultJson IS NULL AND d.id=a.runId
       AND d.projectId=? AND d.workflowId=a.workflowId AND d.definitionVersion=a.definitionVersion
       AND d.executionSource=?
     WHERE ranked.rowOrder=1
     ORDER BY a.createdAt DESC,a.id DESC LIMIT 50`,
    [workflow.id, definitionVersion, canReadDataStatus, workflow.projectId, scenarioDataflowSource]
  );
  return rows;
}

export async function listWorkflowScenarios(user: ProjectUser, workflowId: string, definitionVersion?: number) {
  const workflow = await requireVisibleWorkflow(user, workflowId);
  const enabled = Boolean(workflow.projectId && workflowScenarioProjectEnabled(workflow.projectId));
  const db = getSharedPool();
  const projectAccess = workflow.flowType === "data" && workflow.projectId
    ? getProjectAccess(user, workflow.projectId, { includeArchived: true })
    : Promise.resolve(undefined);
  const [access, [scenarios], project, runs] = await Promise.all([
    getWorkflowAccess(user, workflowId),
    db.query<ScenarioRow[]>(
      "SELECT id,name,revision,inputJson,assertionsJson FROM workflow_test_scenario WHERE workflowId=? ORDER BY updatedAt DESC,id DESC LIMIT 50",
      [workflowId]
    ),
    projectAccess,
    definitionVersion === undefined
      ? db.query<AttemptRow[]>(
          "SELECT id,scenarioId,scenarioName,scenarioRevision,definitionVersion,runId,createdAt,resultJson FROM workflow_test_scenario_run WHERE workflowId=? ORDER BY createdAt DESC,id DESC LIMIT 50",
          [workflowId]
        ).then(([rows]) => rows)
      : projectAccess.then(project =>
          readReviewAttempts(workflow, definitionVersion, project?.permissions.has("project:view") ?? false)
        ),
  ]);
  const evidence = runs.map(run => presentAttempt(run));
  // Read only terminal attempts with no saved evidence, with bounded concurrent reads.
  const unresolved = runs.flatMap((run, index) =>
    !run.resultJson && scenarioTerminalStatus.safeParse(run.liveRunStatus).success ? [{ run, index }] : []);
  for (let i = 0; i < unresolved.length; i += 4) {
    await Promise.all(unresolved.slice(i, i + 4).map(async ({ run, index }) => {
      const { result, runStatus } = await resolveAttemptResult(user, workflow, run);
      evidence[index] = presentAttempt(run, result, runStatus);
    }));
  }
  const canEdit = enabled && !workflow.archivedAt && access.permissions.has("workflow:edit");
  const canRun = canEdit && workflow.status === "draft" &&
    (workflow.flowType === "data"
      ? (project?.permissions.has("project:workflow:edit") ?? false)
      : access.permissions.has("workflow:run"));
  return {
    enabled,
    canEdit,
    canRun,
    flowType: workflow.flowType,
    definitionVersion: workflow.definitionVersion,
    scenarios: scenarios.map(presentScenario),
    runs: evidence,
  };
}

export async function saveWorkflowScenario(user: ProjectUser, input: SaveInput) {
  const workflow = await requireVisibleWorkflow(user, input.workflowId);
  requireTestingProject(workflow);
  assertApplicable(workflow, input.assertions);
  return commitWorkflowMutation(user, async (connection, actor) => {
    await lockWorkflowMutation(connection, actor, workflow.id, workflow, ["workflow:edit"]);
    const inputJson = JSON.stringify(input.input);
    const assertionsJson = JSON.stringify(input.assertions);
    if (input.scenarioId && input.expectedRevision) {
      const [saved] = await connection.query<mysql.ResultSetHeader>(
        "UPDATE workflow_test_scenario SET name=?,inputJson=?,assertionsJson=?,updatedByUserId=?,revision=revision+1 WHERE workflowId=? AND id=? AND revision=?",
        [input.name, inputJson, assertionsJson, actor.id, workflow.id, input.scenarioId, input.expectedRevision]
      );
      if (saved.affectedRows !== 1)
        throw new TRPCError({ code: "CONFLICT", message: "场景已变更，请重新读取后保存。" });
      return { id: input.scenarioId, revision: input.expectedRevision + 1 };
    }
    const [[{ total }]] = await connection.query<mysql.RowDataPacket[]>(
      "SELECT COUNT(*) AS total FROM workflow_test_scenario WHERE workflowId=?", [workflow.id]
    );
    if (Number(total) >= 50)
      throw new TRPCError({ code: "BAD_REQUEST", message: "该流程已保存 50 个场景。" });
    const id = randomUUID();
    await connection.query(
      "INSERT INTO workflow_test_scenario (id,workflowId,name,inputJson,assertionsJson,createdByUserId,updatedByUserId) VALUES (?,?,?,?,?,?,?)",
      [id, workflow.id, input.name, inputJson, assertionsJson, actor.id, actor.id]
    );
    return { id, revision: 1 };
  });
}

export async function runWorkflowScenario(user: ProjectUser, input: StartInput) {
  const workflow = await requireVisibleWorkflow(user, input.workflowId);
  const projectId = requireTestingProject(workflow);
  const attempt = await commitWorkflowMutation(user, async (connection, actor) => {
    await lockWorkflowMutation(connection, actor, workflow.id, workflow,
      workflow.flowType === "data" ? ["workflow:edit"] : ["workflow:edit", "workflow:run"]);
    if (workflow.flowType === "data") {
      const project = await getProjectAccess(actor, projectId, { connection, lock: "shared" });
      if (!project.permissions.has("project:workflow:edit")) {
        throw new TRPCError({ code: "FORBIDDEN", message: "发起数据场景需要项目流程编辑权限。" });
      }
    }

    const [existing] = await connection.query<AttemptRow[]>(
      "SELECT * FROM workflow_test_scenario_run WHERE id=? FOR UPDATE",
      [input.requestId]
    );
    const original = existing[0];
    if (original) {
      if (original.workflowId !== workflow.id || original.scenarioId !== input.scenarioId ||
          original.requestedByUserId !== actor.id || original.scenarioRevision !== input.expectedRevision ||
          original.definitionVersion !== input.expectedDefinitionVersion) {
        throw new TRPCError({ code: "CONFLICT", message: "该请求编号已用于另一项试跑，请重新发起。" });
      }
      return original;
    }
    if (workflow.status !== "draft" || workflow.definitionVersion !== input.expectedDefinitionVersion) {
      throw new TRPCError({
        code: "CONFLICT",
        message: "请在测试项目保存候选草稿，重新读取版本后发起试跑。",
      });
    }
    const [[scenario]] = await connection.query<ScenarioRow[]>(
      "SELECT id,name,revision,inputJson,assertionsJson FROM workflow_test_scenario WHERE workflowId=? AND id=?",
      [workflow.id, input.scenarioId]
    );
    if (!scenario || scenario.revision !== input.expectedRevision) {
      throw new TRPCError({ code: "CONFLICT", message: "场景已变更，请重新读取后发起试跑。" });
    }
    assertApplicable(workflow, presentScenario(scenario).assertions);
    await connection.query(
      `INSERT INTO workflow_test_scenario_run
       (id,scenarioId,workflowId,scenarioRevision,flowType,definitionVersion,scenarioName,inputJson,assertionsJson,requestedByUserId)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
      [input.requestId, scenario.id, workflow.id, scenario.revision, workflow.flowType,
        workflow.definitionVersion, scenario.name, scenario.inputJson, scenario.assertionsJson, actor.id]
    );
    return { runId: null, inputJson: scenario.inputJson };
  });

  if (attempt.runId) return { id: input.requestId, runId: attempt.runId };
  const scope = { workflowId: workflow.id, projectId, flowType: workflow.flowType, requestId: input.requestId };
  let queued = await recoverWorkflowScenarioRun(user, scope);
  if (!queued) {
    try {
      queued = await startWorkflowScenarioRun(user, {
        ...scope,
        expectedDefinitionVersion: input.expectedDefinitionVersion,
        input: JSON.parse(attempt.inputJson),
      });
    } catch (error) {
      if (!(error instanceof TRPCError) ||
          !["BAD_REQUEST", "CONFLICT", "FORBIDDEN", "PRECONDITION_FAILED"].includes(error.code)) {
        throw error;
      }
      const rejected: StoredResult = {
        status: "failed", runStatus: null, assertions: [], error: error.message,
      };
      await getSharedPool().query(
        "UPDATE workflow_test_scenario_run SET resultJson=? WHERE id=? AND workflowId=? AND runId IS NULL AND resultJson IS NULL",
        [JSON.stringify(rejected), input.requestId, workflow.id]
      );
      throw error;
    }
  }
  const { runId } = queued;
  await getSharedPool().query(
    "UPDATE workflow_test_scenario_run SET runId=?,resultJson=NULL WHERE id=? AND workflowId=? AND runId IS NULL",
    [runId, input.requestId, workflow.id]
  );
  return { id: input.requestId, runId };
}

async function resolveAttemptResult(user: ProjectUser, workflow: Workflow, attempt: AttemptRow) {
  const existing = readResult(attempt.resultJson);
  if (existing || !attempt.runId || !workflow.projectId) {
    return { result: existing, runStatus: existing?.runStatus ?? null };
  }
  const facts = await readWorkflowScenarioFacts(user, {
    workflowId: workflow.id, projectId: workflow.projectId, flowType: attempt.flowType,
    runId: attempt.runId, definitionVersion: attempt.definitionVersion,
  });
  const runStatus = facts.status;
  if (!scenarioTerminalStatus.safeParse(runStatus).success) return { result: null, runStatus };
  const assertions = evaluateWorkflowScenario(JSON.parse(attempt.assertionsJson), facts);
  const result: StoredResult = {
    status: !facts.dataEvidenceError && assertions.every(item => item.passed) ? "passed" : "failed",
    runStatus,
    assertions,
    error: facts.dataEvidenceError,
  };
  // Only the first terminal read materializes the report. Concurrent readers reuse that result.
  const db = getSharedPool();
  const [written] = await db.query<mysql.ResultSetHeader>(
    "UPDATE workflow_test_scenario_run SET resultJson=? WHERE id=? AND workflowId=? AND resultJson IS NULL",
    [JSON.stringify(result), attempt.id, workflow.id]
  );
  if (written.affectedRows === 0) {
    const [[stored]] = await db.query<AttemptRow[]>(
      "SELECT resultJson FROM workflow_test_scenario_run WHERE id=? AND workflowId=?",
      [attempt.id, workflow.id]
    );
    const firstResult = readResult(stored?.resultJson ?? null);
    if (firstResult) return { result: firstResult, runStatus: firstResult.runStatus };
  }
  return { result, runStatus };
}

export async function getWorkflowScenarioReport(user: ProjectUser, workflowId: string, scenarioRunId: string) {
  const workflow = await requireVisibleWorkflow(user, workflowId);
  const db = getSharedPool();
  const [[attempt]] = await db.query<AttemptRow[]>(
    "SELECT * FROM workflow_test_scenario_run WHERE workflowId=? AND id=?",
    [workflowId, scenarioRunId]
  );
  if (!attempt)
    throw new TRPCError({ code: "NOT_FOUND", message: "没有找到该场景的试跑记录。" });

  const { result, runStatus } = await resolveAttemptResult(user, workflow, attempt);
  // Read current child permissions and states after resolving the parent result.
  const links = attempt.runId && attempt.flowType !== "data"
    ? (await readDurableRunLinks(attempt.runId, user)).filter(link => link.direction === "child")
    : [];
  const childNames = new Map<string, string>();
  if (links.length) {
    const [rows] = await db.query<mysql.RowDataPacket[]>(
      `SELECT l.id,n.nodeName
         FROM workflow_run_link l
         JOIN workflow_wait_subscription w ON w.id=l.waitId
         JOIN workflow_node_run n ON n.id=w.nodeRunId
        WHERE l.parentRunId=? AND l.id IN (?)`,
      [attempt.runId, links.map(link => link.id)]
    );
    for (const row of rows) childNames.set(String(row.id), String(row.nodeName));
  }
  const childRuns = links.map(({ id, nodeId, workflowId, runId, version, childStatus, attempt }) => ({
    id,
    nodeId,
    nodeName: childNames.get(id) || nodeId,
    workflowId,
    runId,
    version,
    childStatus,
    attempt,
  }));
  return {
    ...presentAttempt(attempt, result, runStatus),
    assertions: result?.assertions ?? [],
    error: result?.error ?? null,
    childRuns,
  };
}
