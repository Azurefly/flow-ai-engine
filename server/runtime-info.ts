import { getLlmServiceStatus } from "./llm-configuration";
import mysql from "mysql2/promise";
import { ENV } from "./_core/env";
import { getWorkflowWorkerStatus } from "./workflow-worker";
import { getRuntimeModels } from "./workflow-engine";
import { getSharedPool } from "./db";
import { assistantHistoryIndexes } from "./assistant-history-query";
import { effectiveWorkerStatus } from "./worker-presence";
import { version as packageVersion } from "../package.json";

export const DATABASE_MIGRATION_VERSION = "0054_workflow_test_scenarios";
export const DATABASE_MIGRATION_EPOCH = 1796109163173;
export const DATABASE_REQUIRED_COLUMN_COUNT = 108;
export const PUBLIC_APP_VERSION = packageVersion;

export function getPublicReadiness(ready: boolean) {
  return { ready };
}

export function getPublicVersion() {
  return { version: PUBLIC_APP_VERSION };
}

function db() {
  return getSharedPool();
}

export function getCapabilityStatus(llm?: { configured: boolean; message: string }, worker = getWorkflowWorkerStatus()) {
  return [
    {
      id: "state-control-workflow",
      label: "状态/控制流程",
      status: worker.started ? "beta" : "disabled",
      reason: worker.started
        ? "已在独立 MySQL 8.4 验收库通过故障注入恢复测试；生产环境故障恢复演练仍需完成。"
        : "持久化 Worker 未启动。",
    },
    {
      id: "human-approval",
      label: "人工审批与或签/会签",
      status: "beta",
      reason:
        "已在独立 MySQL 8.4 验收库通过或签/会签并发测试；生产组织和审批路由验收仍需完成。",
    },
    {
      id: "llm-node",
      label: "LLM 节点",
      status: (llm ? llm.configured : ENV.llmApiKey) ? "beta" : "disabled",
      reason: llm ? llm.message : ENV.llmApiKey
        ? "Provider 已配置，仍需真实模型 E2E。"
        : "OPENAI_API_KEY 未配置。",
    },
    {
      id: "dataflow",
      label: "数据流",
      status: "experimental",
      reason:
        "支持持久作业、检查点、MySQL、固定版本的分页 API 和 CSV。外部写回须经业务管理者确认并核对目标回执，各操作可按部署配置关闭。",
    },
  ] as const;
}

export function getRuntimeInfo(llm?: { configured: boolean; message: string }, worker = getWorkflowWorkerStatus()) {
  return {
    buildId:
      process.env.BUILD_ID ||
      process.env.BUILD_SHA ||
      process.env.GIT_SHA ||
      "not-injected",
    buildTime: process.env.BUILD_TIME || "not-injected",
    imageId: process.env.IMAGE_ID || process.env.IMAGE_DIGEST || "not-injected",
    migrationVersion: DATABASE_MIGRATION_VERSION,
    nodeEnv: process.env.NODE_ENV || "development",
    worker,
    capabilities: getCapabilityStatus(llm, worker),
  };
}

export async function checkReadiness() {
  const checks = {
    database: { ok: false, message: "not checked" },
    migrations: { ok: false, message: "not checked" },
    worker: { ok: false, message: "not checked" },
    llm: { ok: true, message: "optional" },
  };
  try {
    await db().query("SELECT 1");
    checks.database = { ok: true, message: "connected" };
    const [migrationRows] = await db().query<mysql.RowDataPacket[]>(
      "SELECT MAX(created_at) AS latestMigrationAt FROM __drizzle_migrations"
    );
    const [tableRows] = await db().query<mysql.RowDataPacket[]>(
      `SELECT COUNT(DISTINCT table_name) AS count
         FROM information_schema.tables
        WHERE table_schema=DATABASE()
          AND table_name IN ('workflow_run_job','workflow_task_group','workflow_outbox_event','workflow_state_transition','project_service_endpoint','workflow_wait_subscription','workflow_milestone','workflow_task_schedule','dataflow_run_job','dataflow_node_run','dataflow_dataset_artifact','dataflow_lineage_edge','data_source_test_run','resource_creation_request','workflow_creation_request','assistant_agent','assistant_session','assistant_turn','project_import_batch','project_import_row','dataflow_manual_receipt','assistant_turn_job','data_connector_page','data_connector_version','data_connector_write','directory_import_batch','workflow_run_link','login_failure_window','worker_heartbeat','workflow_test_scenario','workflow_test_scenario_run')`
    );
    const [columnRows] = await db().query<mysql.RowDataPacket[]>(
      `SELECT COUNT(*) AS count
         FROM information_schema.columns
        WHERE table_schema=DATABASE() AND (
          (table_name='workflow' AND column_name IN ('archivedAt','publishedExecutionPlanJson','publishedExecutionPlanHash')) OR
          (table_name='workflow_run' AND column_name IN ('executionPlanJson','executionPlanHash','executionSource','definitionVersion','requestId','flowType','businessKey','currentStateCode','currentStateNodeId','stateVersion','endReason')) OR
          (table_name='workflow_task' AND column_name IN ('approvalOrder','requestId','operationCode','ownerVersion','outcomeHandlesJson')) OR
          (table_name='dataflow_run' AND column_name IN ('executionPlanJson','executionPlanHash','executionSource','definitionVersion','requestId','checkpointJson','watermarkInputJson','watermarkOutputJson','cancellationJson','admissionPermission')) OR
          (table_name='dataflow_node_run' AND column_name='status' AND column_type='enum(''running'',''success'',''failed'',''skipped'',''cancelled'')') OR
          (table_name='dataflow_schedule' AND column_name IN ('schedulerType','revision','nextRunAt','lastError')) OR
          (table_name='dataflow_node_run' AND column_name IN ('inputArtifactsJson','outputArtifactsJson','metricsJson','jobLeaseToken')) OR
          (table_name='data_source_test_run' AND column_name IN ('status','configHash','leaseToken','errorCategory','evidenceJson')) OR
          (table_name='resource_creation_request' AND column_name IN ('id','actorUserId','projectId','resourceKind','requestKeyHash','payloadHash','resourceId','createdAt')) OR
          (table_name='workflow_creation_request' AND column_name IN ('id','actorUserId','projectId','requestKind','requestKeyHash','payloadHash','workflowId','createdAt')) OR
          (table_name='project_service_endpoint' AND column_name='targetEnvironment') OR
          (table_name='assistant_agent' AND column_name IN ('draftVersion','publishedVersion')) OR
          (table_name='assistant_session' AND column_name IN ('ownerUserId','revision','configJson')) OR
          (table_name='assistant_turn' AND column_name IN ('requestId','payloadHash')) OR
          (table_name='flow_project' AND column_name='lifecycleVersion') OR
          (table_name='workflow_milestone' AND column_name='executionKey') OR
          (table_name='workflow_state_transition' AND column_name IN ('nodeId','executionKey')) OR
          (table_name='workflow_wait_subscription' AND column_name='executionKey') OR
          (table_name IN ('workflow_task','workflow_task_group') AND column_name='executionKey') OR
          (table_name='assistant_turn_job' AND column_name='leaseUntil') OR
          (table_name='data_connector_page' AND column_name='pageNo') OR
          (table_name='data_connector_version' AND column_name='contentHash') OR
          (table_name='data_connector_write' AND column_name='operationKey') OR
          (table_name='directory_import_batch' AND column_name='rowsJson') OR
          (table_name='workflow_run_link' AND column_name='executionKey') OR
          (table_name='workflow_wait_subscription' AND column_name='waitType' AND column_type='enum(''timer'',''message'',''child'')') OR
          (table_name='authorization_audit_log' AND column_name='requestId') OR
          (table_name='organization_unit_role' AND column_name IN ('includeDescendants','effectiveFrom','expiresAt')) OR
          (table_name='workflow_test_scenario' AND column_name IN ('id','workflowId','name','revision','inputJson','assertionsJson','createdByUserId','updatedByUserId','createdAt','updatedAt')) OR
          (table_name='workflow_test_scenario_run' AND column_name IN ('id','scenarioId','scenarioRevision','workflowId','flowType','definitionVersion','scenarioName','inputJson','assertionsJson','requestedByUserId','runId','resultJson','createdAt'))
        )`
    );
    const [indexRows] = await db().query<mysql.RowDataPacket[]>(
      `SELECT COUNT(DISTINCT CONCAT(table_name,':',index_name)) AS count
         FROM information_schema.statistics
        WHERE table_schema=DATABASE() AND (non_unique=0 OR (table_name='dataflow_schedule' AND index_name='dataflow_schedule_due_idx')) AND (
          (table_name='workflow_run_job' AND index_name='workflow_run_job_idempotency_unique') OR
          (table_name='workflow_outbox_event' AND index_name='workflow_outbox_dedupe_unique') OR
          (table_name='workflow_state_transition' AND index_name='workflow_state_transition_run_sequence_unique')
          OR (table_name='project_service_endpoint' AND index_name='project_service_endpoint_project_ref_unique')
          OR (table_name='workflow_wait_subscription' AND index_name='workflow_wait_subscription_run_node_unique' AND column_name='executionKey')
          OR (table_name='workflow_task_group' AND index_name='workflow_task_group_run_node_unique' AND column_name='executionKey')
          OR (table_name='workflow_task' AND index_name='workflow_task_run_node_assignee_unique' AND column_name='executionKey')
          OR (table_name='workflow_milestone' AND index_name='workflow_milestone_run_node_unique' AND column_name='executionKey')
          OR (table_name='workflow_state_transition' AND index_name='workflow_state_transition_run_visit_unique' AND column_name='executionKey')
          OR (table_name='workflow_task_schedule' AND index_name='workflow_task_schedule_task_event_recipient_unique')
          OR (table_name='dataflow_run_job' AND index_name='dataflow_run_job_run_unique')
          OR (table_name='dataflow_node_run' AND index_name='dataflow_node_run_run_node_unique')
          OR (table_name='dataflow_node_run' AND index_name='dataflow_node_run_run_sequence_unique')
          OR (table_name='dataflow_dataset_artifact' AND index_name='dataflow_dataset_artifact_node_run_unique')
          OR (table_name='dataflow_dataset_artifact' AND index_name='dataflow_dataset_artifact_run_node_unique')
          OR (table_name='dataflow_lineage_edge' AND index_name='dataflow_lineage_edge_unique')
          OR (table_name='dataflow_schedule' AND index_name='dataflow_schedule_due_idx')
          OR (table_name='assistant_turn' AND index_name IN ('assistant_turn_revision_unique','assistant_turn_request_unique'))
          OR (table_name='assistant_turn_job' AND index_name='assistant_job_request_unique')
          OR (table_name='workflow_run_link' AND index_name IN ('workflow_link_visit_call','workflow_link_child'))
          OR (table_name IN ('data_connector_page','data_connector_write') AND index_name='PRIMARY')
          OR (table_name='resource_creation_request' AND index_name='resource_creation_request_identity_unique')
          OR (table_name='workflow_creation_request' AND index_name='workflow_creation_request_identity_unique')
        )`
    );
    const [projectUnitCollationRows] = await db().query<mysql.RowDataPacket[]>(
      `SELECT COUNT(*) AS count
         FROM information_schema.columns
        WHERE table_schema=DATABASE()
          AND table_name='flow_project_unit'
          AND column_name IN ('id','projectId','unitId')
          AND collation_name='utf8mb4_0900_ai_ci'`
    );
    const [creationIndexRows] = await db().query<mysql.RowDataPacket[]>(
      `SELECT COUNT(*) AS count FROM information_schema.statistics
       WHERE table_schema=DATABASE() AND table_name='resource_creation_request'
         AND index_name='resource_creation_request_identity_unique' AND non_unique=0
         AND ((seq_in_index=1 AND column_name='actorUserId')
           OR (seq_in_index=2 AND column_name='projectId')
           OR (seq_in_index=3 AND column_name='resourceKind')
           OR (seq_in_index=4 AND column_name='requestKeyHash'))`
    );
    const [workflowCreationIndexRows] = await db().query<mysql.RowDataPacket[]>(
      `SELECT COUNT(*) AS count FROM information_schema.statistics
       WHERE table_schema=DATABASE() AND table_name='workflow_creation_request'
         AND index_name='workflow_creation_request_identity_unique' AND non_unique=0
         AND ((seq_in_index=1 AND column_name='actorUserId')
           OR (seq_in_index=2 AND column_name='requestKeyHash'))`
    );
    const [historyIndexes] = await db().query<mysql.RowDataPacket[]>(
      `SELECT index_name AS name,
              GROUP_CONCAT(CONCAT(column_name,':',collation) ORDER BY seq_in_index) AS parts
         FROM information_schema.statistics
        WHERE table_schema=DATABASE() AND table_name='assistant_session'
          AND index_name IN (?) AND is_visible='YES' AND index_type='BTREE'
        GROUP BY index_name`,
      [Object.keys(assistantHistoryIndexes)]
    );
    const orderedIndexes = new Map(historyIndexes.map(row => [row.name, row.parts]));
    const latestMigrationAt = Number(migrationRows[0]?.latestMigrationAt ?? 0);
    const complete =
      latestMigrationAt >= DATABASE_MIGRATION_EPOCH &&
      Number(tableRows[0]?.count ?? 0) === 31 &&
      Number(columnRows[0]?.count ?? 0) === DATABASE_REQUIRED_COLUMN_COUNT &&
      Number(indexRows[0]?.count ?? 0) === 26 &&
      Number(projectUnitCollationRows[0]?.count ?? 0) === 3 &&
      Number(creationIndexRows[0]?.count ?? 0) === 4 &&
      Number(workflowCreationIndexRows[0]?.count ?? 0) === 2 &&
      Object.entries(assistantHistoryIndexes).every(([name, parts]) => orderedIndexes.get(name) === parts);
    checks.migrations = complete
      ? { ok: true, message: DATABASE_MIGRATION_VERSION }
      : {
          ok: false,
          message: `${DATABASE_MIGRATION_VERSION} migration is incomplete`,
        };
  } catch (error) {
    checks.database = {
      ok: false,
      message: error instanceof Error ? error.message : String(error),
    };
    checks.migrations = { ok: false, message: "database check failed" };
  }
  const worker = await effectiveWorkerStatus().catch(() => getWorkflowWorkerStatus());
  checks.worker = worker.started
    ? { ok: true, message: worker.processing ? "processing" : "idle" }
    : { ok: false, message: "worker is not started" };
  let llmStatus;
  try { llmStatus = await getLlmServiceStatus(); }
  catch { llmStatus = { configured: false, message: "无法读取模型服务配置。" }; }
  if (process.env.LLM_REQUIRED === "true") {
    if (!llmStatus.configured) {
      checks.llm = { ok: false, message: llmStatus.message };
    } else {
      try {
        const models = await getRuntimeModels();
        checks.llm = models.length
          ? { ok: true, message: `${models.length} model(s) available` }
          : { ok: false, message: "provider returned no models" };
      } catch (error) {
        checks.llm = {
          ok: false,
          message: error instanceof Error ? error.message : String(error),
        };
      }
    }
  }
  return {
    ready: Object.values(checks).every(check => check.ok),
    checks,
    runtime: getRuntimeInfo(llmStatus, worker),
  };
}
