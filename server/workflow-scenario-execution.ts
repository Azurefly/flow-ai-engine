import { TRPCError } from "@trpc/server";
import type mysql from "mysql2/promise";
import type { WorkflowScenarioFacts } from "../shared/workflow-scenario";
import { getSharedPool } from "./db";
import { normalizeRows } from "./dataflow-dataset-rows";
import {
  readDataflowRows,
  type ArtifactIndex,
} from "./dataflow-artifact-store";
import { parseJson } from "./dataflow-execution";
import { getWorkflowAccess } from "./iam-service";
import { dataflowRunReceipt, runDataflow } from "./p2-service";
import { getProjectAccess, type ProjectUser } from "./project-service";
import { WorkflowCompileError } from "./workflow-compiler";
import {
  maxScenarioResultRows,
  scenarioDataflowSource,
  workflowScenarioJobNamespace,
  workflowScenarioProjectEnabled,
} from "./workflow-scenario-policy";
import { submitWorkflowRun, wakeWorkflowWorker } from "./workflow-worker";

export { workflowScenarioProjectEnabled };

type ScenarioWorkflow = {
  workflowId: string;
  projectId: string;
  flowType: "state" | "control" | "data";
};
type ScenarioRequest = ScenarioWorkflow & { requestId: string };
type ScenarioRun = ScenarioWorkflow & {
  runId: string;
  definitionVersion: number;
};
type ScenarioStart = ScenarioRequest & {
  expectedDefinitionVersion: number;
  input: Record<string, unknown>;
};

function missingScenarioRun() {
  return new TRPCError({
    code: "NOT_FOUND",
    message: "场景运行不存在或无访问权限。",
  });
}

async function requireScenarioFactsAccess(
  user: ProjectUser,
  input: ScenarioWorkflow
) {
  const access = await getWorkflowAccess(user, input.workflowId);
  if (!access.permissions.has("workflow:view")) throw missingScenarioRun();
  if (input.flowType === "data") {
    const project = await getProjectAccess(user, input.projectId, {
      includeArchived: true,
    });
    if (!project.permissions.has("project:view")) throw missingScenarioRun();
  }
}

export async function startWorkflowScenarioRun(
  user: ProjectUser,
  input: ScenarioStart
): Promise<{ runId: string }> {
  if (!workflowScenarioProjectEnabled(input.projectId))
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "场景试跑只能在配置的独立测试项目中执行。",
    });
  try {
    if (input.flowType === "data") {
      const submitted = await runDataflow(user, {
        projectId: input.projectId,
        workflowId: input.workflowId,
        data: input.input,
        mode: "test",
        expectedDefinitionVersion: input.expectedDefinitionVersion,
        idempotencyKey: input.requestId,
        scenario: { requestId: input.requestId },
      });
      wakeWorkflowWorker();
      return { runId: submitted.runId };
    }
    const access = await getWorkflowAccess(user, input.workflowId);
    if (
      !access.permissions.has("workflow:edit") ||
      !access.permissions.has("workflow:run")
    )
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "当前账号需要流程编辑和运行权限。",
      });
    const submitted = await submitWorkflowRun({
      workflowId: input.workflowId,
      triggeredBy: user,
      workflowInput: input.input,
      triggerType: "test",
      expectedDefinitionVersion: input.expectedDefinitionVersion,
      idempotencyKey: input.requestId,
      requestId: input.requestId,
      scenario: {
        projectId: input.projectId,
        flowType: input.flowType,
        tokenVersion: user.tokenVersion,
      },
    });
    return { runId: submitted.runId };
  } catch (error) {
    if (error instanceof WorkflowCompileError)
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: error.message,
        cause: error,
      });
    throw error;
  }
}

export async function recoverWorkflowScenarioRun(
  user: ProjectUser,
  input: ScenarioRequest
): Promise<{ runId: string } | null> {
  await requireScenarioFactsAccess(user, input);
  if (input.flowType === "data") {
    const receipt = await dataflowRunReceipt(user, {
      projectId: input.projectId,
      workflowId: input.workflowId,
      mode: "test",
      idempotencyKey: input.requestId,
      scenario: { requestId: input.requestId },
    });
    return receipt ? { runId: receipt.runId } : null;
  }
  const [rows] = await getSharedPool().query<mysql.RowDataPacket[]>(
    `SELECT r.id FROM workflow_run_job j
         JOIN workflow_run r ON r.id=j.runId JOIN workflow w ON w.id=r.workflowId
       WHERE j.idempotencyKey=? AND w.projectId=? AND r.workflowId=? AND r.flowType=?
         AND r.triggeredByUserId=? AND r.requestId=?`,
    [
      `${workflowScenarioJobNamespace}:${input.workflowId}:${user.id}:${input.requestId}`,
      input.projectId,
      input.workflowId,
      input.flowType,
      user.id,
      input.requestId,
    ]
  );
  return rows[0] ? { runId: String(rows[0].id) } : null;
}

async function readNodeFacts(
  runId: string,
  flowType: ScenarioWorkflow["flowType"]
) {
  const table = flowType === "data" ? "dataflow_node_run" : "workflow_node_run";
  const [rows] = await getSharedPool().query<mysql.RowDataPacket[]>(
    `SELECT nodeId,status,COUNT(*) AS occurrences FROM ${table}
     WHERE runId=? AND status IN ('success','failed') GROUP BY nodeId,status ORDER BY nodeId`,
    [runId]
  );
  return {
    nodeVisits: Object.fromEntries(
      rows
        .filter(row => row.status === "success")
        .map(row => [String(row.nodeId), Number(row.occurrences)])
    ),
    failedNodeIds: rows
      .filter(row => row.status === "failed")
      .map(row => String(row.nodeId)),
  };
}

type DataEvidence = Pick<
  WorkflowScenarioFacts,
  "rows" | "dataEvidenceError" | "totalRows"
>;

async function readTerminalRows(
  runId: string,
  artifactIds: string[]
): Promise<DataEvidence> {
  const [artifacts] = await getSharedPool().query<mysql.RowDataPacket[]>(
    "SELECT id,format,partitionJson,dataJson,rowCount FROM dataflow_dataset_artifact WHERE runId=? AND id IN (?)",
    [runId, artifactIds]
  );
  const artifactsById = new Map(
    artifacts.map(artifact => [String(artifact.id), artifact])
  );
  const result: Record<string, unknown>[] = [];
  for (const id of artifactIds) {
    const artifact = artifactsById.get(id);
    const count = Number(artifact?.rowCount);
    if (
      !artifact ||
      !Number.isSafeInteger(count) ||
      count < 0 ||
      result.length + count > maxScenarioResultRows
    )
      return {
        rows: [],
        dataEvidenceError: "试跑终点产物不完整或超过行数上限，无法核对结果。",
      };
    let rows: Record<string, unknown>[];
    try {
      rows =
        artifact.format === "ndjson"
          ? await readDataflowRows(
              id,
              parseJson(artifact.partitionJson, null) as ArtifactIndex,
              count
            )
          : normalizeRows(parseJson(artifact.dataJson, {}));
    } catch {
      return {
        rows: [],
        dataEvidenceError: "试跑终点产物无法读取或完整性校验失败。",
      };
    }
    if (rows.length !== count)
      return {
        rows: [],
        dataEvidenceError: "试跑终点产物行数与登记记录不一致。",
      };
    result.push(...rows);
  }
  return { rows: result, totalRows: result.length };
}

export async function readWorkflowScenarioFacts(
  user: ProjectUser,
  input: ScenarioRun
): Promise<WorkflowScenarioFacts> {
  await requireScenarioFactsAccess(user, input);
  const [rows] =
    input.flowType === "data"
      ? await getSharedPool().query<mysql.RowDataPacket[]>(
          `SELECT status,JSON_EXTRACT(outputJson,'$.terminalArtifacts') AS terminalArtifacts
       FROM dataflow_run WHERE id=? AND projectId=? AND workflowId=? AND definitionVersion=?
         AND executionSource=? LIMIT 1`,
          [
            input.runId,
            input.projectId,
            input.workflowId,
            input.definitionVersion,
            scenarioDataflowSource,
          ]
        )
      : await getSharedPool().query<mysql.RowDataPacket[]>(
          `SELECT r.status, r.finalOutputJson FROM workflow_run r JOIN workflow w ON w.id=r.workflowId
       WHERE r.id=? AND w.projectId=? AND r.workflowId=? AND r.flowType=? AND r.definitionVersion=?
         AND JSON_CONTAINS(r.authorizationSnapshotJson,'true','$.scenario') LIMIT 1`,
          [
            input.runId,
            input.projectId,
            input.workflowId,
            input.flowType,
            input.definitionVersion,
          ]
        );
  const result = rows[0];
  if (!result) throw missingScenarioRun();
  const status = String(result.status);
  const nodeFacts = await readNodeFacts(input.runId, input.flowType);
  if (input.flowType === "data") {
    const facts = { status, ...nodeFacts, tasks: [], rows: [] };
    if (status !== "success") return facts;
    const artifactIds = parseJson(result.terminalArtifacts, []);
    if (
      !Array.isArray(artifactIds) ||
      !artifactIds.length ||
      artifactIds.some(id => typeof id !== "string") ||
      new Set(artifactIds).size !== artifactIds.length
    )
      return { ...facts, dataEvidenceError: "试跑没有可核对的终点产物。" };
    return { ...facts, ...(await readTerminalRows(input.runId, artifactIds)) };
  }
  const [tasks] = await getSharedPool().query<mysql.RowDataPacket[]>(
    `SELECT id,nodeId,COALESCE(assignedUserId,claimedByUserId) AS userId,status,
       CASE WHEN JSON_TYPE(JSON_EXTRACT(resultJson,'$.outcome'))='STRING'
         THEN JSON_UNQUOTE(JSON_EXTRACT(resultJson,'$.outcome')) END AS outcome,
       CASE WHEN JSON_TYPE(JSON_EXTRACT(resultJson,'$.decision'))='STRING'
         THEN JSON_UNQUOTE(JSON_EXTRACT(resultJson,'$.decision')) END AS decision
     FROM workflow_task WHERE runId=? ORDER BY createdAt,id`,
    [input.runId]
  );
  return {
    status,
    ...nodeFacts,
    output: (parseJson(result.finalOutputJson, null) as { result?: unknown } | null)?.result,
    tasks: tasks.map(task => ({
      id: String(task.id),
      nodeId: String(task.nodeId),
      userId: task.userId == null ? null : Number(task.userId),
      status: String(task.status),
      outcome: task.outcome || task.decision || undefined,
    })),
    rows: [],
  };
}
