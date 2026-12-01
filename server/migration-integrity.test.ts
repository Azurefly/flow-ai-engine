import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const scheduleBucketMigration = readFileSync(
  new URL("../drizzle/0006_thankful_ben_grimm.sql", import.meta.url),
  "utf8"
);
const signingMigration = readFileSync(
  new URL("../drizzle/0011_restore_signing_roles.sql", import.meta.url),
  "utf8"
);
const organizationMigration = readFileSync(
  new URL("../drizzle/0012_greedy_firebird.sql", import.meta.url),
  "utf8"
);
const nodeSequenceMigration = readFileSync(
  new URL("../drizzle/0013_node_run_sequence.sql", import.meta.url),
  "utf8"
);
const workflowJobMigration = readFileSync(
  new URL("../drizzle/0014_tidy_bucky.sql", import.meta.url),
  "utf8"
);
const workflowArchiveMigration = readFileSync(
  new URL("../drizzle/0015_workflow_archive.sql", import.meta.url),
  "utf8"
);
const workflowArchiveSnapshot = readFileSync(
  new URL("../drizzle/meta/0015_snapshot.json", import.meta.url),
  "utf8"
);
const workflowOutboxMigration = readFileSync(
  new URL("../drizzle/0020_durable_outbox.sql", import.meta.url),
  "utf8"
);
const stateOutcomeMigration = readFileSync(
  new URL("../drizzle/0022_state_outcome_facts.sql", import.meta.url),
  "utf8"
);
const serviceEndpointMigration = readFileSync(
  new URL("../drizzle/0023_project_service_endpoints.sql", import.meta.url),
  "utf8"
);
const workflowWaitMigration = readFileSync(
  new URL("../drizzle/0024_durable_workflow_waits.sql", import.meta.url),
  "utf8"
);
const workflowMilestoneMigration = readFileSync(
  new URL("../drizzle/0025_control_milestones.sql", import.meta.url),
  "utf8"
);
const workflowTaskScheduleMigration = readFileSync(
  new URL("../drizzle/0026_durable_task_schedules.sql", import.meta.url),
  "utf8"
);
const dataflowExecutionPlanMigration = readFileSync(
  new URL("../drizzle/0027_dataflow_execution_plan.sql", import.meta.url),
  "utf8"
);
const durableDataflowWorkerMigration = readFileSync(
  new URL("../drizzle/0028_durable_dataflow_worker.sql", import.meta.url),
  "utf8"
);
const dataflowArtifactMigration = readFileSync(
  new URL("../drizzle/0029_dataflow_artifact_lineage.sql", import.meta.url),
  "utf8"
);
const dataSourceTestMigration = readFileSync(
  new URL("../drizzle/0030_data_source_test_jobs.sql", import.meta.url),
  "utf8"
);
const runExecutionSourceMigration = readFileSync(
  new URL("../drizzle/0032_run_execution_source.sql", import.meta.url),
  "utf8"
);
const serviceEndpointEnvironmentMigration = readFileSync(
  new URL("../drizzle/0033_service_endpoint_environment.sql", import.meta.url),
  "utf8"
);
const projectUnitCollationMigration = readFileSync(
  new URL("../drizzle/0034_project_unit_collation.sql", import.meta.url),
  "utf8"
);
const projectServiceSource = readFileSync(
  new URL("./project-service.ts", import.meta.url),
  "utf8"
);
const migrationJournal = readFileSync(
  new URL("../drizzle/meta/_journal.json", import.meta.url),
  "utf8"
);

describe("database migration integrity", () => {
  it("persists dataflow checkpoints, immutable artifacts and lineage edges", () => {
    expect(dataflowArtifactMigration).toContain(
      "ALTER TABLE `dataflow_run` ADD `checkpointJson` json"
    );
    expect(dataflowArtifactMigration).toContain(
      "ALTER TABLE `dataflow_node_run` ADD `jobLeaseToken` varchar(48)"
    );
    expect(dataflowArtifactMigration).toContain(
      "CREATE TABLE `dataflow_dataset_artifact`"
    );
    expect(dataflowArtifactMigration).toContain(
      "dataflow_dataset_artifact_node_run_unique"
    );
    expect(dataflowArtifactMigration).toContain(
      "CREATE TABLE `dataflow_lineage_edge`"
    );
    expect(dataflowArtifactMigration).toContain("dataflow_lineage_edge_unique");
  });
  it("persists source verification jobs with bounded leases and redacted evidence", () => {
    expect(dataSourceTestMigration).toContain(
      "CREATE TABLE `data_source_test_run`"
    );
    expect(dataSourceTestMigration).toContain(
      "`configHash` varchar(64) NOT NULL"
    );
    expect(dataSourceTestMigration).toContain("`errorCategory` enum(");
    expect(dataSourceTestMigration).toContain("`evidenceJson` json");
    expect(dataSourceTestMigration).toContain("data_source_test_run_claim_idx");
    expect(dataSourceTestMigration).toContain("ON DELETE cascade");
  });
  it("persists the selected workflow plan source and definition version with each run", () => {
    expect(runExecutionSourceMigration).toContain(
      "ALTER TABLE `workflow_run` ADD `executionSource` varchar(24)"
    );
    expect(runExecutionSourceMigration).toContain(
      "ALTER TABLE `workflow_run` ADD `definitionVersion` int"
    );
    expect(runExecutionSourceMigration).toContain(
      "ALTER TABLE `dataflow_run` ADD `executionSource` varchar(24)"
    );
    expect(runExecutionSourceMigration).toContain(
      "ALTER TABLE `dataflow_run` ADD `definitionVersion` int"
    );
  });
  it("persists leased dataflow jobs and ordered node execution facts", () => {
    expect(durableDataflowWorkerMigration).toContain(
      "CREATE TABLE `dataflow_run_job`"
    );
    expect(durableDataflowWorkerMigration).toContain(
      "dataflow_run_job_run_unique"
    );
    expect(durableDataflowWorkerMigration).toContain(
      "dataflow_run_job_claim_idx"
    );
    expect(durableDataflowWorkerMigration).toContain(
      "CREATE TABLE `dataflow_node_run`"
    );
    expect(durableDataflowWorkerMigration).toContain(
      "dataflow_node_run_run_node_unique"
    );
    expect(durableDataflowWorkerMigration).toContain(
      "dataflow_node_run_run_sequence_unique"
    );
    expect(
      durableDataflowWorkerMigration.match(/ON DELETE cascade/g)
    ).toHaveLength(2);
  });
  it("persists immutable dataflow execution plans and request tracing", () => {
    expect(dataflowExecutionPlanMigration).toContain(
      "ALTER TABLE `dataflow_run` ADD `executionPlanJson` json"
    );
    expect(dataflowExecutionPlanMigration).toContain(
      "ALTER TABLE `dataflow_run` ADD `executionPlanHash` varchar(64)"
    );
    expect(dataflowExecutionPlanMigration).toContain(
      "ALTER TABLE `dataflow_run` ADD `requestId` varchar(100)"
    );
  });
  it("persists idempotent human-task reminder and escalation schedules", () => {
    expect(workflowTaskScheduleMigration).toContain(
      "CREATE TABLE `workflow_task_schedule`"
    );
    expect(workflowTaskScheduleMigration).toContain(
      "enum('reminder','due','escalation')"
    );
    expect(workflowTaskScheduleMigration).toContain(
      "workflow_task_schedule_task_event_recipient_unique"
    );
  });
  it("persists idempotent control-flow milestones separately from business state", () => {
    expect(workflowMilestoneMigration).toContain(
      "CREATE TABLE `workflow_milestone`"
    );
    expect(workflowMilestoneMigration).toContain(
      "workflow_milestone_run_node_unique"
    );
    expect(workflowMilestoneMigration).toContain(
      "`milestoneCode` varchar(96) NOT NULL"
    );
    expect(workflowMilestoneMigration).not.toContain("currentStateCode");
  });
  it("registers every post-state migration in the standard Drizzle migration chain", () => {
    const journal = JSON.parse(migrationJournal) as {
      entries: Array<{ idx: number; tag: string }>;
    };
    expect(journal.entries.filter(item => item.idx >= 24).map(item => item.tag)).toEqual([
      "0024_durable_workflow_waits",
      "0025_control_milestones",
      "0026_durable_task_schedules",
      "0027_dataflow_execution_plan",
      "0028_durable_dataflow_worker",
      "0029_dataflow_artifact_lineage",
      "0030_data_source_test_jobs",
      "0031_audit_and_run_indexes",
      "0032_run_execution_source",
      "0033_service_endpoint_environment",
      "0034_project_unit_collation",
      "0035_custom_role_audit_actions",
      "0036_wait_execution_identity",
      "0037_task_execution_identity",
      "0038_project_lifecycle",
      "0039_loop_visit_facts",
      "0040_dataflow_native_schedule",
      "0041_resource_creation_requests",
      "0042_workflow_creation_requests",
      "0043_dataflow_cancellation",
      "0044_dataflow_admission_permission",
      "0045_assistant_sessions",
      "0046_assistant_completed_tasks",
      "0047_assistant_workspace_actions",
      "0048_audit_operations",
      "0049_governed_capabilities",
      "0050_assistant_history_indexes",
      "0051_assistant_workflow_creation_default",
      "0052_assistant_workspace_default",
      "0053_runtime_scaling",
      "0054_workflow_test_scenarios",
    ]);
    expect(journal.entries.at(-1)?.idx).toBe(54);
  });
  it("adds workflow scenarios and versioned evidence without changing existing data", () => {
    const migration = readFileSync(
      new URL("../drizzle/0054_workflow_test_scenarios.sql", import.meta.url),
      "utf8"
    );
    expect(migration).toMatch(/CREATE TABLE `workflow_test_scenario`/);
    expect(migration).toMatch(/CREATE TABLE `workflow_test_scenario_run`/);
    expect(migration).toContain("`scenarioRevision` int NOT NULL");
    expect(migration).toContain("`definitionVersion` int NOT NULL");
    expect(migration).toContain("`assertionsJson` longtext NOT NULL");
    expect(migration).toContain("`resultJson` longtext,");
    expect(migration).toContain("(`workflowId`,`definitionVersion`,`createdAt`,`id`)");
    expect(migration).not.toMatch(/(?:^|\n)\s*(?:DROP|TRUNCATE|DELETE|UPDATE)\b/i);
    for (const [, table] of migration.matchAll(/ALTER TABLE `([^\s`]+)`/g)) {
      expect(["workflow_test_scenario", "workflow_test_scenario_run"]).toContain(table);
    }
  });
  it("等待分支迁移原子替换唯一约束并保留所有旧记录", () => {
    const migration = readFileSync(
      new URL("../drizzle/0036_wait_execution_identity.sql", import.meta.url),
      "utf8"
    );
    expect(migration).toContain("DEFAULT 'legacy' NOT NULL");
    expect(migration).toContain("UNIQUE(`runId`,`nodeId`,`executionKey`)");
    expect(migration.match(/ALTER TABLE/g)).toHaveLength(1);
    expect(migration).not.toMatch(/DELETE|TRUNCATE|DROP TABLE/i);
  });
  it("审批组与成员唯一约束包含执行身份且保留旧数据", () => {
    const migration = readFileSync(
      new URL("../drizzle/0037_task_execution_identity.sql", import.meta.url),
      "utf8"
    );
    expect(migration.match(/ALTER TABLE/g)).toHaveLength(2);
    expect(migration.match(/DEFAULT 'legacy' NOT NULL/g)).toHaveLength(2);
    expect(migration).toContain("UNIQUE(`runId`,`nodeId`,`executionKey`)");
    expect(migration).toContain(
      "UNIQUE(`runId`,`nodeId`,`assignedUserId`,`executionKey`)"
    );
    expect(migration).not.toMatch(/DELETE|TRUNCATE|DROP TABLE/i);
  });
  it("persists timer and message waits with idempotent run-node identity", () => {
    expect(workflowWaitMigration).toContain(
      "CREATE TABLE `workflow_wait_subscription`"
    );
    expect(workflowWaitMigration).toContain("enum('timer','message')");
    expect(workflowWaitMigration).toContain(
      "workflow_wait_subscription_run_node_unique"
    );
    expect(workflowWaitMigration).toContain("`checkpointJson` json NOT NULL");
  });
  it("creates project-scoped endpoint references without plaintext secret columns", () => {
    expect(serviceEndpointMigration).toContain(
      "CREATE TABLE `project_service_endpoint`"
    );
    expect(serviceEndpointMigration).toContain(
      "`allowedHostsJson` json NOT NULL"
    );
    expect(serviceEndpointMigration).toContain("`secretRef` varchar(255)");
    expect(serviceEndpointMigration).toContain(
      "project_service_endpoint_project_ref_unique"
    );
    expect(serviceEndpointMigration).not.toMatch(
      /`(secretValue|password|apiKey)`/i
    );
  });
  it("adds an endpoint target label and leaves historic endpoints explicitly unclassified", () => {
    expect(serviceEndpointEnvironmentMigration).toContain(
      "ALTER TABLE `project_service_endpoint`"
    );
    expect(serviceEndpointEnvironmentMigration).toContain(
      "`targetEnvironment` enum('unclassified','development','test','staging','production') NOT NULL DEFAULT 'unclassified'"
    );
    expect(serviceEndpointEnvironmentMigration).not.toMatch(
      /UPDATE `?project_service_endpoint`? SET `?status`?/i
    );
    expect(serviceEndpointEnvironmentMigration).not.toContain("DROP TABLE");
  });
  it("aligns department-project grant collations without replacing grant data", () => {
    expect(projectUnitCollationMigration).toContain(
      "CREATE TABLE IF NOT EXISTS `flow_project_unit`"
    );
    expect(projectUnitCollationMigration).toContain(
      "DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci"
    );
    expect(projectUnitCollationMigration).toContain(
      "CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci"
    );
    expect(projectUnitCollationMigration).not.toMatch(
      /DROP TABLE|TRUNCATE|DELETE FROM/i
    );
    expect(projectServiceSource).toContain(
      "DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci"
    );
  });
  it("adds the dataflow schedule bucket once before creating its unique constraint", () => {
    const statements = scheduleBucketMigration
      .split("--> statement-breakpoint")
      .map(statement => statement.trim())
      .filter(Boolean);

    expect([
      ...scheduleBucketMigration.matchAll(/ADD(?: COLUMN)? `scheduleBucket`/g),
    ]).toHaveLength(1);
    expect(statements).toHaveLength(2);
    expect(statements[0]).toContain(
      "ADD COLUMN `scheduleBucket` varchar(96) NULL"
    );
    expect(statements[1]).toContain(
      "ADD CONSTRAINT `dataflow_run_schedule_bucket_unique`"
    );
  });

  it("creates replacement unique indexes before dropping foreign-key support indexes", () => {
    const statements = signingMigration
      .split("--> statement-breakpoint")
      .map(statement => statement.trim())
      .filter(Boolean);
    const participantReplacement = statements.findIndex(statement =>
      statement.includes("workflow_participant_run_user_role_unique")
    );
    const participantDrop = statements.findIndex(statement =>
      statement.includes("DROP INDEX `workflow_participant_run_user_unique`")
    );
    const taskReplacement = statements.findIndex(statement =>
      statement.includes("workflow_task_run_node_assignee_unique")
    );
    const taskDrop = statements.findIndex(statement =>
      statement.includes("DROP INDEX `workflow_task_run_node_unique`")
    );
    expect(participantReplacement).toBeGreaterThanOrEqual(0);
    expect(taskReplacement).toBeGreaterThanOrEqual(0);
    expect(participantReplacement).toBeLessThan(participantDrop);
    expect(taskReplacement).toBeLessThan(taskDrop);
  });

  it("adds BDP-compatible organization fields and a constrained department-role binding table", () => {
    expect(organizationMigration).toContain(
      "CREATE TABLE `organization_unit_role`"
    );
    expect(organizationMigration).toContain(
      "CONSTRAINT `organization_unit_role_unique` UNIQUE(`unitId`,`roleId`)"
    );
    expect(organizationMigration).toContain("ADD `unitType` varchar(64)");
    expect(organizationMigration).toContain("ADD `unitLevel` int");
    expect(organizationMigration).toContain("ADD `standardCode` varchar(96)");
    expect(organizationMigration).toContain("ADD `areaCode` varchar(96)");
    expect(organizationMigration).toContain("ADD `category` varchar(96)");
    expect(organizationMigration).toContain(
      "ADD `sortOrder` int DEFAULT 0 NOT NULL"
    );
    expect(organizationMigration).toContain("ADD `description` text");
  });

  it("adds a per-run node sequence counter and unique node execution order", () => {
    expect(nodeSequenceMigration).toContain(
      "ADD `nextNodeSequence` int DEFAULT 0 NOT NULL"
    );
    expect(nodeSequenceMigration).toContain("ADD `sequenceNo` int");
    expect(nodeSequenceMigration).toContain(
      "CONSTRAINT `workflow_node_run_sequence_unique` UNIQUE(`runId`,`sequenceNo`)"
    );
  });

  it("creates a durable leased workflow execution queue", () => {
    expect(workflowJobMigration).toContain("CREATE TABLE `workflow_run_job`");
    expect(workflowJobMigration).toContain(
      "`idempotencyKey` varchar(160) NOT NULL"
    );
    expect(workflowJobMigration).toContain("`leaseExpiresAt` timestamp");
    expect(workflowJobMigration).toContain(
      "`maxAttempts` int NOT NULL DEFAULT 3"
    );
    expect(workflowJobMigration).toContain(
      "workflow_run_job_idempotency_unique"
    );
    expect(workflowJobMigration).toContain("workflow_run_job_claim_idx");
    expect(workflowJobMigration).toContain("ON DELETE cascade");
  });

  it("adds recoverable workflow archive metadata and an index", () => {
    expect(workflowArchiveMigration).toContain(
      "ADD `archivedAt` timestamp NULL"
    );
    expect(workflowArchiveMigration).toContain(
      "ADD `archivedByUserId` int NULL"
    );
    expect(workflowArchiveMigration).toContain("workflow_archived_by_user_fk");
    expect(workflowArchiveMigration).toContain("workflow_archived_idx");
    expect(workflowArchiveSnapshot).toContain('"workflow_archived_by_user_fk"');
    expect(workflowArchiveSnapshot).toContain('"onDelete": "set null"');
  });

  it("creates a deduplicated, leased and retryable workflow outbox", () => {
    expect(workflowOutboxMigration).toContain(
      "CREATE TABLE `workflow_outbox_event`"
    );
    expect(workflowOutboxMigration).toContain(
      "enum('queued','leased','delivered','failed')"
    );
    expect(workflowOutboxMigration).toContain("workflow_outbox_dedupe_unique");
    expect(workflowOutboxMigration).toContain("workflow_outbox_claim_idx");
    expect(workflowOutboxMigration).toContain(
      "`maxAttempts` int NOT NULL DEFAULT 8"
    );
  });

  it("adds durable workflow state facts and explicit human-task outcomes", () => {
    expect(stateOutcomeMigration).toContain(
      "CREATE TABLE `workflow_state_transition`"
    );
    expect(stateOutcomeMigration).toContain(
      "workflow_state_transition_run_sequence_unique"
    );
    expect(stateOutcomeMigration).toContain(
      "ADD `currentStateCode` varchar(160)"
    );
    expect(stateOutcomeMigration).toContain(
      "ADD `stateVersion` int DEFAULT 0 NOT NULL"
    );
    expect(stateOutcomeMigration).toContain("ADD `outcomeHandlesJson` json");
    expect(stateOutcomeMigration).toContain("ADD `groupOutcome` varchar(96)");
    expect(
      stateOutcomeMigration.indexOf("UPDATE `workflow_run` r JOIN")
    ).toBeLessThan(
      stateOutcomeMigration.indexOf(
        "MODIFY `flowType` enum('state','control','data') NOT NULL"
      )
    );
    expect(
      stateOutcomeMigration.indexOf(
        "UPDATE `workflow_task` SET `operationCode`=`nodeId`"
      )
    ).toBeLessThan(
      stateOutcomeMigration.indexOf(
        "MODIFY `operationCode` varchar(160) NOT NULL"
      )
    );
  });
});

it("角色审计迁移追加新操作并保留所有历史枚举值", () => {
  const sql = readFileSync(
    new URL("../drizzle/0035_custom_role_audit_actions.sql", import.meta.url),
    "utf8"
  );
  for (const action of [
    "login_success",
    "login_failed",
    "logout",
    "user_created",
    "user_updated",
    "user_disabled",
    "role_assigned",
    "role_revoked",
    "temporary_role_assigned",
    "temporary_role_revoked",
    "role_created",
    "role_updated",
    "role_deleted",
  ])
    expect(sql).toContain(`'${action}'`);
  expect(sql).not.toMatch(/DROP\s|DELETE\s|TRUNCATE\s/i);
});

it("资源创建回执迁移按账号、业务、资源类型和请求摘要唯一，不迁移或删除旧资源", () => {
  const migration = readFileSync(
    new URL("../drizzle/0041_resource_creation_requests.sql", import.meta.url),
    "utf8"
  );
  expect(migration).toContain(
    "UNIQUE (`actorUserId`,`projectId`,`resourceKind`,`requestKeyHash`)"
  );
  expect(migration).toContain("`payloadHash` varchar(64) NOT NULL");
  expect(migration).toContain("`resourceId` varchar(36) NOT NULL");
  expect(migration).not.toMatch(/DELETE FROM|TRUNCATE|DROP TABLE|ALTER TABLE/);
  expect(migration).not.toContain("payloadJson");
});

it("流程创建回执只新增表，不重建已有资源或业务记录",()=>{
  const migration=readFileSync(new URL("../drizzle/0042_workflow_creation_requests.sql",import.meta.url),"utf8");
  expect(migration).toContain("CREATE TABLE `workflow_creation_request`");
  expect(migration).not.toContain("CREATE TABLE `resource_creation_request`");
  expect(migration).not.toMatch(/(?:^|\n)\s*(?:DROP|TRUNCATE|DELETE|UPDATE|ALTER)\b/i);
  expect(migration).toContain("UNIQUE (`actorUserId`,`requestKeyHash`)");
  expect(migration).toContain("REFERENCES `users`");
  expect(migration).not.toContain("REFERENCES `workflow`");
  expect(migration).not.toContain("REFERENCES `flow_project`");
});
