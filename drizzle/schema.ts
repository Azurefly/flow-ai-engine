import {
  bigint,
  boolean,
  datetime,
  foreignKey,
  index,
  int,
  json,
  longtext,
  mysqlEnum,
  mysqlTable,
  primaryKey,
  text,
  timestamp,
  unique,
  varchar,
} from "drizzle-orm/mysql-core";
import { sql } from "drizzle-orm";

export const loginFailureWindows = mysqlTable("login_failure_window", {
  keyHash: varchar("keyHash", { length: 64 }).primaryKey(),
  failures: int("failures").notNull().default(0),
  firstFailureAt: bigint("firstFailureAt", { mode: "number" }).notNull(),
  lockedUntil: bigint("lockedUntil", { mode: "number" }).notNull().default(0),
  lockLevel: int("lockLevel").notNull().default(0),
  expiresAt: bigint("expiresAt", { mode: "number" }).notNull(),
}, table => [index("login_failure_expiry_idx").on(table.expiresAt)]);

export const workerHeartbeats = mysqlTable("worker_heartbeat", {
  id: varchar("id", { length: 64 }).primaryKey(),
  buildId: varchar("buildId", { length: 128 }).notNull(),
  statusJson: json("statusJson").notNull(),
  updatedAt: timestamp("updatedAt", { fsp: 3 }).notNull().defaultNow(),
}, table => [index("worker_build_time_idx").on(table.buildId, table.updatedAt)]);

/** Internal identities. The physical table is retained from the recovery database. */
export const users = mysqlTable("users", {
  id: int("id").autoincrement().primaryKey(),
  openId: varchar("openId", { length: 64 }).unique(),
  username: varchar("username", { length: 64 }).unique(),
  passwordHash: varchar("passwordHash", { length: 255 }),
  name: varchar("name", { length: 160 }),
  email: varchar("email", { length: 320 }),
  loginMethod: varchar("loginMethod", { length: 64 }),
  role: mysqlEnum("role", ["user", "admin"]).default("user").notNull(),
  status: mysqlEnum("status", ["active", "disabled"])
    .default("active")
    .notNull(),
  tokenVersion: int("tokenVersion").default(1).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  lastSignedIn: timestamp("lastSignedIn").defaultNow().notNull(),
});

/** Original-compatible organization tree used to resolve departments and direct superiors. */
export const organizationUnits = mysqlTable(
  "organization_unit",
  {
    id: varchar("id", { length: 36 }).primaryKey(),
    code: varchar("code", { length: 64 }).notNull().unique(),
    name: varchar("name", { length: 160 }).notNull(),
    parentUnitId: varchar("parentUnitId", { length: 36 }),
    managerUserId: int("managerUserId").references(() => users.id),
    unitType: varchar("unitType", { length: 64 }),
    unitLevel: int("unitLevel"),
    standardCode: varchar("standardCode", { length: 96 }),
    areaCode: varchar("areaCode", { length: 96 }),
    category: varchar("category", { length: 96 }),
    sortOrder: int("sortOrder").default(0).notNull(),
    description: text("description"),
    status: mysqlEnum("status", ["active", "disabled"])
      .default("active")
      .notNull(),
    createdByUserId: int("createdByUserId")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => [
    index("organization_unit_parent_idx").on(table.parentUnitId),
    index("organization_unit_manager_idx").on(table.managerUserId),
  ]
);

/** A user may belong to multiple units; one primary unit drives direct-superior resolution. */
export const organizationMemberships = mysqlTable(
  "organization_membership",
  {
    id: varchar("id", { length: 36 }).primaryKey(),
    unitId: varchar("unitId", { length: 36 })
      .notNull()
      .references(() => organizationUnits.id),
    userId: int("userId")
      .notNull()
      .references(() => users.id),
    title: varchar("title", { length: 160 }),
    isPrimary: boolean("isPrimary").default(false).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => [
    unique("organization_membership_unit_user_unique").on(
      table.unitId,
      table.userId
    ),
    index("organization_membership_user_primary_idx").on(
      table.userId,
      table.isPrimary
    ),
  ]
);

/** Hashed, revocable browser sessions. */
export const sessions = mysqlTable(
  "auth_session",
  {
    id: varchar("id", { length: 36 }).primaryKey(),
    userId: int("userId")
      .notNull()
      .references(() => users.id),
    tokenHash: varchar("tokenHash", { length: 64 }).notNull().unique(),
    expiresAt: timestamp("expiresAt").notNull(),
    revokedAt: timestamp("revokedAt"),
    lastSeenAt: timestamp("lastSeenAt").defaultNow().notNull(),
    userAgent: varchar("userAgent", { length: 255 }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => [index("auth_session_user_idx").on(table.userId)]
);

export const roles = mysqlTable("iam_role", {
  id: int("id").autoincrement().primaryKey(),
  code: varchar("code", { length: 64 }).notNull().unique(),
  name: varchar("name", { length: 120 }).notNull(),
  description: text("description"),
  scope: mysqlEnum("scope", ["system", "workflow"]).notNull(),
  isSystem: boolean("isSystem").default(false).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

/** Department members inherit these system-scoped IAM roles in real time. */
export const organizationUnitRoles = mysqlTable(
  "organization_unit_role",
  {
    id: varchar("id", { length: 36 }).primaryKey(),
    unitId: varchar("unitId", { length: 36 })
      .notNull()
      .references(() => organizationUnits.id),
    roleId: int("roleId")
      .notNull()
      .references(() => roles.id),
    includeDescendants: boolean("includeDescendants").default(true).notNull(),
    effectiveFrom: timestamp("effectiveFrom").defaultNow().notNull(),
    expiresAt: timestamp("expiresAt"),
    createdByUserId: int("createdByUserId")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => [
    unique("organization_unit_role_unique").on(table.unitId, table.roleId),
    index("organization_unit_role_role_idx").on(table.roleId),
    index("organization_unit_role_effective_idx").on(
      table.effectiveFrom,
      table.expiresAt
    ),
  ]
);

export const permissions = mysqlTable("permission", {
  id: int("id").autoincrement().primaryKey(),
  code: varchar("code", { length: 96 }).notNull().unique(),
  name: varchar("name", { length: 160 }).notNull(),
  description: text("description"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});

export const rolePermissions = mysqlTable(
  "role_permission",
  {
    id: int("id").autoincrement().primaryKey(),
    roleId: int("roleId")
      .notNull()
      .references(() => roles.id),
    permissionId: int("permissionId")
      .notNull()
      .references(() => permissions.id),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => [
    unique("role_permission_unique_idx").on(table.roleId, table.permissionId),
  ]
);

/** System or resource-scoped grants. expiresAt creates a temporary role automatically. */
export const roleAssignments = mysqlTable(
  "role_assignment",
  {
    id: varchar("id", { length: 36 }).primaryKey(),
    userId: int("userId")
      .notNull()
      .references(() => users.id),
    roleId: int("roleId")
      .notNull()
      .references(() => roles.id),
    scopeType: mysqlEnum("scopeType", ["system", "workflow"]).notNull(),
    scopeId: varchar("scopeId", { length: 36 }),
    effectiveFrom: timestamp("effectiveFrom").defaultNow().notNull(),
    expiresAt: timestamp("expiresAt"),
    revokedAt: timestamp("revokedAt"),
    grantedByUserId: int("grantedByUserId").references(() => users.id),
    revokedByUserId: int("revokedByUserId").references(() => users.id),
    note: varchar("note", { length: 320 }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => [index("role_assignment_user_idx").on(table.userId)]
);

/** Original business/project workspace; project data is isolated from other tenants. */
export const flowProjects = mysqlTable(
  "flow_project",
  {
    id: varchar("id", { length: 36 }).primaryKey(),
    ownerUserId: int("ownerUserId")
      .notNull()
      .references(() => users.id),
    domainId: varchar("domainId", { length: 36 }).references(
      () => workDomains.id
    ),
    code: varchar("code", { length: 64 }).notNull(),
    name: varchar("name", { length: 160 }).notNull(),
    description: text("description"),
    status: mysqlEnum("status", ["active", "archived"])
      .default("active")
      .notNull(),
    lifecycleVersion: int("lifecycleVersion").default(1).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => [
    unique("flow_project_owner_code_unique").on(table.ownerUserId, table.code),
    index("flow_project_owner_updated_idx").on(
      table.ownerUserId,
      table.updatedAt
    ),
    index("flow_project_domain_updated_idx").on(
      table.domainId,
      table.updatedAt
    ),
  ]
);

/** Project roles mirror the original workspace boundary without weakening workflow-level IAM. */
export const flowProjectMembers = mysqlTable(
  "flow_project_member",
  {
    id: varchar("id", { length: 36 }).primaryKey(),
    projectId: varchar("projectId", { length: 36 })
      .notNull()
      .references(() => flowProjects.id),
    userId: int("userId")
      .notNull()
      .references(() => users.id),
    role: mysqlEnum("role", [
      "owner",
      "designer",
      "operator",
      "viewer",
    ]).notNull(),
    effectiveFrom: timestamp("effectiveFrom").defaultNow().notNull(),
    expiresAt: timestamp("expiresAt"),
    revokedAt: timestamp("revokedAt"),
    grantedByUserId: int("grantedByUserId").references(() => users.id),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => [
    unique("flow_project_member_unique").on(
      table.projectId,
      table.userId,
      table.role
    ),
    index("flow_project_member_user_idx").on(table.userId, table.projectId),
  ]
);

/** Department-level visibility and inherited role for a project. */
export const flowProjectUnits = mysqlTable(
  "flow_project_unit",
  {
    id: varchar("id", { length: 36 }).primaryKey(),
    projectId: varchar("projectId", { length: 36 })
      .notNull()
      .references(() => flowProjects.id),
    unitId: varchar("unitId", { length: 36 })
      .notNull()
      .references(() => organizationUnits.id),
    role: mysqlEnum("role", ["owner", "designer", "operator", "viewer"])
      .default("viewer")
      .notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => [
    unique("flow_project_unit_unique").on(table.projectId, table.unitId),
    index("flow_project_unit_project_idx").on(table.projectId),
    index("flow_project_unit_unit_idx").on(table.unitId),
  ]
);

/** Hierarchical warehouse folders used for readonly discovery and workflow placement. */
export const workflowFolders = mysqlTable(
  "workflow_folder",
  {
    id: varchar("id", { length: 36 }).primaryKey(),
    projectId: varchar("projectId", { length: 36 })
      .notNull()
      .references(() => flowProjects.id),
    parentId: varchar("parentId", { length: 36 }),
    name: varchar("name", { length: 160 }).notNull(),
    description: text("description"),
    createdByUserId: int("createdByUserId")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => [
    unique("workflow_folder_project_parent_name_unique").on(
      table.projectId,
      table.parentId,
      table.name
    ),
    index("workflow_folder_project_idx").on(table.projectId, table.parentId),
  ]
);

export const workflows = mysqlTable(
  "workflow",
  {
    id: varchar("id", { length: 36 }).primaryKey(),
    ownerUserId: int("ownerUserId")
      .notNull()
      .references(() => users.id),
    projectId: varchar("projectId", { length: 36 }).references(
      () => flowProjects.id
    ),
    folderId: varchar("folderId", { length: 36 }).references(
      () => workflowFolders.id
    ),
    processCode: varchar("processCode", { length: 64 }),
    name: varchar("name", { length: 160 }).notNull(),
    description: text("description"),
    flowType: mysqlEnum("flowType", ["state", "control", "data"])
      .default("state")
      .notNull(),
    creationSource: mysqlEnum("creationSource", ["manual", "warehouse"])
      .default("manual")
      .notNull(),
    dataSourceId: varchar("dataSourceId", { length: 36 }),
    auditStatus: mysqlEnum("auditStatus", ["init", "approved", "rejected"])
      .default("init")
      .notNull(),
    status: mysqlEnum("status", ["draft", "published"])
      .default("draft")
      .notNull(),
    publishedAt: timestamp("publishedAt"),
    unpublishedAt: timestamp("unpublishedAt"),
    archivedAt: timestamp("archivedAt"),
    archivedByUserId: int("archivedByUserId"),
    definitionVersion: int("definitionVersion").default(1).notNull(),
    definitionJson: json("definitionJson").notNull(),
    publishedExecutionPlanJson: json("publishedExecutionPlanJson"),
    publishedExecutionPlanHash: varchar("publishedExecutionPlanHash", {
      length: 64,
    }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => [
    index("workflow_owner_updated_idx").on(table.ownerUserId, table.updatedAt),
    index("workflow_project_updated_idx").on(table.projectId, table.updatedAt),
    index("workflow_folder_idx").on(table.folderId),
    index("workflow_data_source_idx").on(table.dataSourceId),
    index("workflow_archived_idx").on(table.archivedAt, table.updatedAt),
    foreignKey({
      columns: [table.archivedByUserId],
      foreignColumns: [users.id],
      name: "workflow_archived_by_user_fk",
    }).onDelete("set null"),
    unique("workflow_project_process_code_unique").on(
      table.projectId,
      table.processCode
    ),
  ]
);

export const workflowMembers = mysqlTable(
  "workflow_member",
  {
    id: varchar("id", { length: 36 }).primaryKey(),
    workflowId: varchar("workflowId", { length: 36 })
      .notNull()
      .references(() => workflows.id),
    userId: int("userId")
      .notNull()
      .references(() => users.id),
    role: mysqlEnum("role", [
      "owner",
      "editor",
      "operator",
      "viewer",
    ]).notNull(),
    effectiveFrom: timestamp("effectiveFrom").defaultNow().notNull(),
    expiresAt: timestamp("expiresAt"),
    revokedAt: timestamp("revokedAt"),
    grantedByUserId: int("grantedByUserId").references(() => users.id),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => [
    unique("workflow_member_unique").on(
      table.workflowId,
      table.userId,
      table.role
    ),
  ]
);

export const workflowRuns = mysqlTable(
  "workflow_run",
  {
    id: varchar("id", { length: 36 }).primaryKey(),
    workflowId: varchar("workflowId", { length: 36 })
      .notNull()
      .references(() => workflows.id),
    ownerUserId: int("ownerUserId")
      .notNull()
      .references(() => users.id),
    flowType: mysqlEnum("flowType", ["state", "control", "data"]).notNull(),
    businessKey: varchar("businessKey", { length: 160 }),
    currentStateCode: varchar("currentStateCode", { length: 160 }),
    currentStateNodeId: varchar("currentStateNodeId", { length: 160 }),
    stateVersion: int("stateVersion").default(0).notNull(),
    endReason: varchar("endReason", { length: 96 }),
    triggerType: mysqlEnum("triggerType", ["manual", "api", "schedule"])
      .default("manual")
      .notNull(),
    status: mysqlEnum("status", [
      "queued",
      "running",
      "waiting",
      "blocked",
      "success",
      "failed",
      "cancelled",
      "terminated",
    ])
      .default("queued")
      .notNull(),
    definitionSnapshotJson: json("definitionSnapshotJson").notNull(),
    inputJson: json("inputJson").notNull(),
    contextJson: json("contextJson").notNull(),
    finalOutputJson: json("finalOutputJson"),
    errorJson: json("errorJson"),
    startedAt: timestamp("startedAt"),
    finishedAt: timestamp("finishedAt"),
    durationMs: int("durationMs"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    nextNodeSequence: int("nextNodeSequence").default(0).notNull(),
    executionLockToken: varchar("executionLockToken", { length: 48 }),
    executionLockExpiresAt: timestamp("executionLockExpiresAt"),
    triggeredByUserId: int("triggeredByUserId").references(() => users.id),
    authorizationSnapshotJson: json("authorizationSnapshotJson"),
    requestId: varchar("requestId", { length: 100 }),
    executionPlanJson: json("executionPlanJson"),
    executionPlanHash: varchar("executionPlanHash", { length: 64 }),
    executionSource: varchar("executionSource", { length: 24 }),
    definitionVersion: int("definitionVersion"),
  },
  table => [
    index("workflow_run_workflow_idx").on(table.workflowId, table.createdAt),
    index("workflow_run_state_idx").on(
      table.workflowId,
      table.currentStateCode,
      table.status
    ),
    index("workflow_run_status_idx").on(table.status, table.createdAt),
  ]
);

/** Durable execution queue. A run can have multiple jobs over its lifetime (start, resume, retry). */
export const workflowRunJobs = mysqlTable(
  "workflow_run_job",
  {
    id: varchar("id", { length: 36 }).primaryKey(),
    runId: varchar("runId", { length: 36 })
      .notNull()
      .references(() => workflowRuns.id, { onDelete: "cascade" }),
    jobType: mysqlEnum("jobType", ["start", "resume"])
      .default("start")
      .notNull(),
    status: mysqlEnum("status", [
      "queued",
      "leased",
      "completed",
      "failed",
      "cancelled",
    ])
      .default("queued")
      .notNull(),
    idempotencyKey: varchar("idempotencyKey", { length: 160 }).notNull(),
    checkpointJson: json("checkpointJson").notNull(),
    resultJson: json("resultJson"),
    lastErrorJson: json("lastErrorJson"),
    attempt: int("attempt").default(0).notNull(),
    maxAttempts: int("maxAttempts").default(3).notNull(),
    availableAt: timestamp("availableAt").defaultNow().notNull(),
    leaseToken: varchar("leaseToken", { length: 48 }),
    leaseExpiresAt: timestamp("leaseExpiresAt"),
    workerId: varchar("workerId", { length: 120 }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
    finishedAt: timestamp("finishedAt"),
    requestId: varchar("requestId", { length: 100 }),
  },
  table => [
    unique("workflow_run_job_idempotency_unique").on(table.idempotencyKey),
    index("workflow_run_job_claim_idx").on(
      table.status,
      table.availableAt,
      table.leaseExpiresAt
    ),
    index("workflow_run_job_run_idx").on(table.runId, table.createdAt),
  ]
);

/** Project allowlisted outbound endpoints. Secret values remain external and are referenced only. */
export const projectServiceEndpoints = mysqlTable(
  "project_service_endpoint",
  {
    id: varchar("id", { length: 36 }).primaryKey(),
    projectId: varchar("projectId", { length: 36 })
      .notNull()
      .references(() => flowProjects.id),
    refCode: varchar("refCode", { length: 64 }).notNull(),
    name: varchar("name", { length: 160 }).notNull(),
    baseUrl: varchar("baseUrl", { length: 2048 }).notNull(),
    targetEnvironment: mysqlEnum("targetEnvironment", [
      "unclassified",
      "development",
      "test",
      "staging",
      "production",
    ])
      .default("unclassified")
      .notNull(),
    allowedHostsJson: json("allowedHostsJson").notNull(),
    secretRef: varchar("secretRef", { length: 255 }),
    authHeaderName: varchar("authHeaderName", { length: 128 }),
    authScheme: varchar("authScheme", { length: 32 }),
    status: mysqlEnum("status", ["active", "disabled"])
      .default("active")
      .notNull(),
    createdByUserId: int("createdByUserId")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => [
    unique("project_service_endpoint_project_ref_unique").on(
      table.projectId,
      table.refCode
    ),
    index("project_service_endpoint_project_status_idx").on(
      table.projectId,
      table.status,
      table.updatedAt
    ),
  ]
);

/** Durable side effects emitted by workflow state changes. Dispatch is leased and retryable. */
export const workflowOutboxEvents = mysqlTable(
  "workflow_outbox_event",
  {
    id: varchar("id", { length: 36 }).primaryKey(),
    eventType: varchar("eventType", { length: 96 }).notNull(),
    aggregateType: varchar("aggregateType", { length: 64 }).notNull(),
    aggregateId: varchar("aggregateId", { length: 160 }).notNull(),
    dedupeKey: varchar("dedupeKey", { length: 190 }).notNull(),
    payloadJson: json("payloadJson").notNull(),
    status: mysqlEnum("status", ["queued", "leased", "delivered", "failed"])
      .default("queued")
      .notNull(),
    attempt: int("attempt").default(0).notNull(),
    maxAttempts: int("maxAttempts").default(8).notNull(),
    availableAt: timestamp("availableAt").defaultNow().notNull(),
    leaseToken: varchar("leaseToken", { length: 48 }),
    leaseExpiresAt: timestamp("leaseExpiresAt"),
    lastErrorJson: json("lastErrorJson"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
    deliveredAt: timestamp("deliveredAt"),
  },
  table => [
    unique("workflow_outbox_dedupe_unique").on(table.dedupeKey),
    index("workflow_outbox_claim_idx").on(
      table.status,
      table.availableAt,
      table.leaseExpiresAt
    ),
    index("workflow_outbox_aggregate_idx").on(
      table.aggregateType,
      table.aggregateId,
      table.createdAt
    ),
  ]
);

export const workflowNodeRuns = mysqlTable(
  "workflow_node_run",
  {
    id: varchar("id", { length: 36 }).primaryKey(),
    runId: varchar("runId", { length: 36 })
      .notNull()
      .references(() => workflowRuns.id),
    sequenceNo: int("sequenceNo"),
    nodeId: varchar("nodeId", { length: 120 }).notNull(),
    nodeType: varchar("nodeType", { length: 48 }).notNull(),
    nodeName: varchar("nodeName", { length: 160 }).notNull(),
    status: mysqlEnum("status", [
      "pending",
      "running",
      "waiting",
      "success",
      "failed",
      "skipped",
    ])
      .default("pending")
      .notNull(),
    inputJson: json("inputJson").notNull(),
    outputJson: json("outputJson"),
    errorJson: json("errorJson"),
    startedAt: timestamp("startedAt"),
    finishedAt: timestamp("finishedAt"),
    durationMs: int("durationMs"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    requestId: varchar("requestId", { length: 100 }),
  },
  table => [
    unique("workflow_node_run_sequence_unique").on(
      table.runId,
      table.sequenceNo
    ),
  ]
);

/** Durable coordination for original single/or-sign/and-sign operate semantics. */
export const workflowTaskGroups = mysqlTable(
  "workflow_task_group",
  {
    id: varchar("id", { length: 36 }).primaryKey(),
    workflowId: varchar("workflowId", { length: 36 })
      .notNull()
      .references(() => workflows.id),
    runId: varchar("runId", { length: 36 })
      .notNull()
      .references(() => workflowRuns.id),
    nodeId: varchar("nodeId", { length: 120 }).notNull(),
    executionKey: varchar("executionKey", { length: 80 })
      .default("legacy")
      .notNull(),
    signMode: mysqlEnum("signMode", [
      "single",
      "orSignFor",
      "andSignFor",
      "sequentialSignFor",
    ])
      .default("single")
      .notNull(),
    totalApprovers: int("totalApprovers").default(1).notNull(),
    requiredApprovals: int("requiredApprovals").default(1).notNull(),
    passPercentBasisPoints: int("passPercentBasisPoints")
      .default(10000)
      .notNull(),
    rejectionPolicy: mysqlEnum("rejectionPolicy", [
      "any_reject",
      "threshold_impossible",
      "collect_all",
    ])
      .default("threshold_impossible")
      .notNull(),
    allowAbstain: boolean("allowAbstain").default(true).notNull(),
    groupOutcome: varchar("groupOutcome", { length: 96 }),
    memberVersion: int("memberVersion").default(0).notNull(),
    status: mysqlEnum("status", ["waiting", "completed", "cancelled"])
      .default("waiting")
      .notNull(),
    nextNodeIdsJson: json("nextNodeIdsJson").notNull(),
    requestId: varchar("requestId", { length: 100 }),
    completedByTaskId: varchar("completedByTaskId", { length: 36 }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    completedAt: timestamp("completedAt"),
  },
  table => [
    unique("workflow_task_group_run_node_unique").on(
      table.runId,
      table.nodeId,
      table.executionKey
    ),
    index("workflow_task_group_run_status_idx").on(table.runId, table.status),
  ]
);

/** Human work created by an operate node; rows remain scoped to their workflow, run and project. */
export const workflowTasks = mysqlTable(
  "workflow_task",
  {
    id: varchar("id", { length: 36 }).primaryKey(),
    workflowId: varchar("workflowId", { length: 36 })
      .notNull()
      .references(() => workflows.id),
    projectId: varchar("projectId", { length: 36 }).references(
      () => flowProjects.id
    ),
    runId: varchar("runId", { length: 36 })
      .notNull()
      .references(() => workflowRuns.id),
    nodeId: varchar("nodeId", { length: 120 }).notNull(),
    executionKey: varchar("executionKey", { length: 80 })
      .default("legacy")
      .notNull(),
    nodeName: varchar("nodeName", { length: 160 }).notNull(),
    taskType: mysqlEnum("taskType", ["operate"]).default("operate").notNull(),
    status: mysqlEnum("status", [
      "pending",
      "claimed",
      "completed",
      "cancelled",
    ])
      .default("pending")
      .notNull(),
    assignedUserId: int("assignedUserId").references(() => users.id),
    candidateUserIdsJson: json("candidateUserIdsJson"),
    approvalGroupId: varchar("approvalGroupId", { length: 36 }).references(
      () => workflowTaskGroups.id
    ),
    signMode: mysqlEnum("signMode", [
      "single",
      "orSignFor",
      "andSignFor",
      "sequentialSignFor",
    ])
      .default("single")
      .notNull(),
    approvalOrder: int("approvalOrder").default(0).notNull(),
    roleKey: varchar("roleKey", { length: 160 }).default("default").notNull(),
    operationName: varchar("operationName", { length: 160 }),
    operationCode: varchar("operationCode", { length: 160 }).notNull(),
    ownerVersion: int("ownerVersion").default(0).notNull(),
    participantSnapshotJson: json("participantSnapshotJson"),
    outcomeHandlesJson: json("outcomeHandlesJson"),
    formSchemaVersion: int("formSchemaVersion"),
    dueAt: timestamp("dueAt"),
    responsibleUserId: int("responsibleUserId"),
    representedUserId: int("representedUserId"),
    delegationId: varchar("delegationId", { length: 36 }),
    pendingStatusName: varchar("pendingStatusName", { length: 160 }),
    claimedByUserId: int("claimedByUserId").references(() => users.id),
    completedByUserId: int("completedByUserId").references(() => users.id),
    instruction: text("instruction"),
    payloadJson: json("payloadJson"),
    resultJson: json("resultJson"),
    nextNodeIdsJson: json("nextNodeIdsJson").notNull(),
    requestId: varchar("requestId", { length: 100 }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    claimedAt: timestamp("claimedAt"),
    completedAt: timestamp("completedAt"),
  },
  table => [
    index("workflow_task_assignee_status_idx").on(
      table.assignedUserId,
      table.status,
      table.createdAt
    ),
    index("workflow_task_workflow_status_idx").on(
      table.workflowId,
      table.status,
      table.createdAt
    ),
    index("workflow_task_approval_group_idx").on(
      table.approvalGroupId,
      table.status
    ),
    unique("workflow_task_run_node_assignee_unique").on(
      table.runId,
      table.nodeId,
      table.assignedUserId,
      table.executionKey
    ),
  ]
);

/** Per-user process status and available operations, mirroring the original people-centric state model. */
export const workflowParticipantStates = mysqlTable(
  "workflow_participant_state",
  {
    id: varchar("id", { length: 36 }).primaryKey(),
    runId: varchar("runId", { length: 36 })
      .notNull()
      .references(() => workflowRuns.id),
    workflowId: varchar("workflowId", { length: 36 })
      .notNull()
      .references(() => workflows.id),
    userId: int("userId")
      .notNull()
      .references(() => users.id),
    roleKey: varchar("roleKey", { length: 160 }).default("default").notNull(),
    stateCode: varchar("stateCode", { length: 160 }),
    stateName: varchar("stateName", { length: 160 }).notNull(),
    flowStatus: varchar("flowStatus", { length: 255 }),
    stateColor: varchar("stateColor", { length: 32 }),
    sourceNodeId: varchar("sourceNodeId", { length: 160 }),
    availableOperationsJson: json("availableOperationsJson"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => [
    unique("workflow_participant_run_user_role_unique").on(
      table.runId,
      table.userId,
      table.roleKey
    ),
    index("workflow_participant_user_updated_idx").on(
      table.userId,
      table.updatedAt
    ),
  ]
);

/** Durable reminder, due and escalation events for human workflow tasks. */
export const workflowTaskSchedules = mysqlTable(
  "workflow_task_schedule",
  {
    id: varchar("id", { length: 36 }).primaryKey(),
    taskId: varchar("taskId", { length: 36 })
      .notNull()
      .references(() => workflowTasks.id, { onDelete: "cascade" }),
    runId: varchar("runId", { length: 36 })
      .notNull()
      .references(() => workflowRuns.id, { onDelete: "cascade" }),
    workflowId: varchar("workflowId", { length: 36 })
      .notNull()
      .references(() => workflows.id, { onDelete: "cascade" }),
    recipientUserId: int("recipientUserId")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    eventType: mysqlEnum("eventType", [
      "reminder",
      "due",
      "escalation",
    ]).notNull(),
    status: mysqlEnum("status", ["scheduled", "fired", "cancelled"])
      .default("scheduled")
      .notNull(),
    fireAt: timestamp("fireAt").notNull(),
    payloadJson: json("payloadJson"),
    requestId: varchar("requestId", { length: 100 }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    firedAt: timestamp("firedAt"),
  },
  table => [
    unique("workflow_task_schedule_task_event_recipient_unique").on(
      table.taskId,
      table.eventType,
      table.recipientUserId
    ),
    index("workflow_task_schedule_due_idx").on(table.status, table.fireAt),
  ]
);

/** Durable control-flow markers. Milestones are auditable but never mutate business state. */
export const workflowMilestones = mysqlTable(
  "workflow_milestone",
  {
    id: varchar("id", { length: 36 }).primaryKey(),
    runId: varchar("runId", { length: 36 })
      .notNull()
      .references(() => workflowRuns.id, { onDelete: "cascade" }),
    workflowId: varchar("workflowId", { length: 36 })
      .notNull()
      .references(() => workflows.id, { onDelete: "cascade" }),
    nodeId: varchar("nodeId", { length: 120 }).notNull(),
    executionKey: varchar("executionKey", { length: 80 })
      .default("legacy")
      .notNull(),
    milestoneCode: varchar("milestoneCode", { length: 96 }).notNull(),
    displayName: varchar("displayName", { length: 160 }).notNull(),
    category: mysqlEnum("category", [
      "business",
      "integration",
      "quality",
      "custom",
    ])
      .default("business")
      .notNull(),
    detailsJson: json("detailsJson"),
    actorUserId: int("actorUserId"),
    requestId: varchar("requestId", { length: 100 }),
    occurredAt: timestamp("occurredAt").defaultNow().notNull(),
  },
  table => [
    unique("workflow_milestone_run_node_unique").on(
      table.runId,
      table.nodeId,
      table.executionKey
    ),
    index("workflow_milestone_workflow_time_idx").on(
      table.workflowId,
      table.occurredAt
    ),
  ]
);

/** Durable timer/message subscriptions resumed through idempotent workflow jobs. */
export const workflowWaitSubscriptions = mysqlTable(
  "workflow_wait_subscription",
  {
    id: varchar("id", { length: 36 }).primaryKey(),
    runId: varchar("runId", { length: 36 })
      .notNull()
      .references(() => workflowRuns.id),
    workflowId: varchar("workflowId", { length: 36 })
      .notNull()
      .references(() => workflows.id),
    nodeId: varchar("nodeId", { length: 128 }).notNull(),
    executionKey: varchar("executionKey", { length: 80 })
      .default("legacy")
      .notNull(),
    nodeRunId: varchar("nodeRunId", { length: 36 })
      .notNull()
      .references(() => workflowNodeRuns.id),
    waitType: mysqlEnum("waitType", ["timer", "message", "child"]).notNull(),
    status: mysqlEnum("status", ["active", "triggered", "cancelled"])
      .default("active")
      .notNull(),
    resumeAt: timestamp("resumeAt"),
    messageName: varchar("messageName", { length: 128 }),
    correlationKey: varchar("correlationKey", { length: 255 }),
    checkpointJson: json("checkpointJson").notNull(),
    triggerPayloadJson: json("triggerPayloadJson"),
    requestId: varchar("requestId", { length: 96 }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    triggeredAt: timestamp("triggeredAt"),
  },
  table => [
    unique("workflow_wait_subscription_run_node_unique").on(
      table.runId,
      table.nodeId,
      table.executionKey
    ),
    index("workflow_wait_subscription_timer_idx").on(
      table.status,
      table.waitType,
      table.resumeAt
    ),
    index("workflow_wait_subscription_message_idx").on(
      table.runId,
      table.status,
      table.messageName,
      table.correlationKey
    ),
  ]
);

/** Immutable state facts. The current state on workflow_run is advanced with the same sequence. */
export const workflowStateTransitions = mysqlTable(
  "workflow_state_transition",
  {
    id: varchar("id", { length: 36 }).primaryKey(),
    runId: varchar("runId", { length: 36 })
      .notNull()
      .references(() => workflowRuns.id, { onDelete: "cascade" }),
    workflowId: varchar("workflowId", { length: 36 })
      .notNull()
      .references(() => workflows.id, { onDelete: "cascade" }),
    sequenceNo: int("sequenceNo").notNull(),
    nodeId: varchar("nodeId", { length: 160 }),
    executionKey: varchar("executionKey", { length: 80 })
      .default("legacy")
      .notNull(),
    fromStateCode: varchar("fromStateCode", { length: 160 }),
    toStateCode: varchar("toStateCode", { length: 160 }).notNull(),
    transitionCode: varchar("transitionCode", { length: 160 }).notNull(),
    taskId: varchar("taskId", { length: 36 }),
    actorUserId: int("actorUserId"),
    responsibleUserId: int("responsibleUserId"),
    representedUserId: int("representedUserId"),
    payloadJson: json("payloadJson"),
    resultJson: json("resultJson"),
    requestId: varchar("requestId", { length: 100 }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => [
    unique("workflow_state_transition_run_sequence_unique").on(
      table.runId,
      table.sequenceNo
    ),
    unique("workflow_state_transition_run_visit_unique").on(
      table.runId,
      table.nodeId,
      table.executionKey
    ),
    index("workflow_state_transition_workflow_idx").on(
      table.workflowId,
      table.createdAt
    ),
  ]
);

/** Administrator-owned settings for approval governance and visible system preferences. */
export const systemSettings = mysqlTable("system_setting", {
  key: varchar("key", { length: 96 }).primaryKey(),
  valueJson: json("valueJson").notNull(),
  updatedByUserId: int("updatedByUserId").references(() => users.id),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

/** Named administrative work domains; projects remain their own data isolation boundary. */
export const workDomains = mysqlTable(
  "work_domain",
  {
    id: varchar("id", { length: 36 }).primaryKey(),
    code: varchar("code", { length: 64 }).notNull().unique(),
    name: varchar("name", { length: 160 }).notNull(),
    description: text("description"),
    status: mysqlEnum("status", ["active", "disabled"])
      .default("active")
      .notNull(),
    createdByUserId: int("createdByUserId")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => [
    index("work_domain_status_updated_idx").on(table.status, table.updatedAt),
  ]
);

/** P2 project-scoped data-source metadata; credentials are referenced, never stored as plaintext. */
export const dataSources = mysqlTable(
  "data_source",
  {
    id: varchar("id", { length: 36 }).primaryKey(),
    projectId: varchar("projectId", { length: 36 })
      .notNull()
      .references(() => flowProjects.id),
    name: varchar("name", { length: 160 }).notNull(),
    sourceType: mysqlEnum("sourceType", [
      "jdbc",
      "api",
      "file",
      "inline",
    ]).notNull(),
    connectionJson: json("connectionJson").notNull(),
    credentialRef: varchar("credentialRef", { length: 255 }),
    status: mysqlEnum("status", ["draft", "verified", "disabled"])
      .default("draft")
      .notNull(),
    lastTestedAt: timestamp("lastTestedAt"),
    createdByUserId: int("createdByUserId")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => [
    unique("data_source_project_name_unique").on(table.projectId, table.name),
    index("data_source_project_updated_idx").on(
      table.projectId,
      table.updatedAt
    ),
  ]
);

export const dataSourceTestRuns = mysqlTable(
  "data_source_test_run",
  {
    id: varchar("id", { length: 36 }).primaryKey(),
    projectId: varchar("projectId", { length: 36 })
      .notNull()
      .references(() => flowProjects.id, { onDelete: "cascade" }),
    sourceId: varchar("sourceId", { length: 36 })
      .notNull()
      .references(() => dataSources.id, { onDelete: "cascade" }),
    sourceType: mysqlEnum("sourceType", [
      "jdbc",
      "api",
      "file",
      "inline",
    ]).notNull(),
    status: mysqlEnum("status", [
      "queued",
      "leased",
      "success",
      "failed",
      "cancelled",
    ])
      .default("queued")
      .notNull(),
    configHash: varchar("configHash", { length: 64 }).notNull(),
    attempt: int("attempt").default(0).notNull(),
    maxAttempts: int("maxAttempts").default(2).notNull(),
    availableAt: timestamp("availableAt").defaultNow().notNull(),
    leaseToken: varchar("leaseToken", { length: 48 }),
    leaseExpiresAt: timestamp("leaseExpiresAt"),
    workerId: varchar("workerId", { length: 96 }),
    endpointHost: varchar("endpointHost", { length: 255 }),
    errorCategory: mysqlEnum("errorCategory", [
      "policy",
      "configuration",
      "dns",
      "network",
      "timeout",
      "authentication",
      "authorization",
      "database",
      "unsupported",
      "stale_configuration",
      "internal",
    ]),
    evidenceJson: json("evidenceJson"),
    errorJson: json("errorJson"),
    latencyMs: int("latencyMs"),
    requestId: varchar("requestId", { length: 100 }),
    triggeredByUserId: int("triggeredByUserId")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    startedAt: timestamp("startedAt"),
    finishedAt: timestamp("finishedAt"),
  },
  table => [
    index("data_source_test_run_claim_idx").on(
      table.status,
      table.availableAt,
      table.leaseExpiresAt
    ),
    index("data_source_test_run_source_created_idx").on(
      table.sourceId,
      table.createdAt
    ),
  ]
);

/** Discoverable project resources derived from a source, such as tables, files, endpoints and views. */
export const dataAssets = mysqlTable(
  "data_asset",
  {
    id: varchar("id", { length: 36 }).primaryKey(),
    projectId: varchar("projectId", { length: 36 })
      .notNull()
      .references(() => flowProjects.id),
    sourceId: varchar("sourceId", { length: 36 }).references(
      () => dataSources.id
    ),
    name: varchar("name", { length: 160 }).notNull(),
    assetType: mysqlEnum("assetType", [
      "table",
      "view",
      "file",
      "endpoint",
      "dataset",
    ]).notNull(),
    schemaJson: json("schemaJson").notNull(),
    sampleJson: json("sampleJson"),
    status: mysqlEnum("status", ["active", "disabled"])
      .default("active")
      .notNull(),
    discoveredAt: timestamp("discoveredAt").defaultNow().notNull(),
    createdByUserId: int("createdByUserId")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => [
    unique("data_asset_source_name_unique").on(table.sourceId, table.name),
    index("data_asset_project_updated_idx").on(
      table.projectId,
      table.updatedAt
    ),
  ]
);

/** Registered UDF metadata is project-scoped; execution remains subject to the dataflow sandbox policy. */
export const dataUdfs = mysqlTable(
  "data_udf",
  {
    id: varchar("id", { length: 36 }).primaryKey(),
    projectId: varchar("projectId", { length: 36 })
      .notNull()
      .references(() => flowProjects.id),
    name: varchar("name", { length: 160 }).notNull(),
    udfType: mysqlEnum("udfType", [
      "sql",
      "javascript",
      "python",
      "jar",
    ]).notNull(),
    description: text("description"),
    paramsJson: json("paramsJson").notNull(),
    returnType: varchar("returnType", { length: 160 }),
    artifactRef: varchar("artifactRef", { length: 255 }),
    status: mysqlEnum("status", ["draft", "approved", "disabled"])
      .default("draft")
      .notNull(),
    createdByUserId: int("createdByUserId")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => [
    unique("data_udf_project_name_unique").on(table.projectId, table.name),
    index("data_udf_project_updated_idx").on(table.projectId, table.updatedAt),
  ]
);

/** Project-owned taxonomy and plugin metadata are kept separate from workflow definitions. */
export const dataTags = mysqlTable(
  "data_tag",
  {
    id: varchar("id", { length: 36 }).primaryKey(),
    projectId: varchar("projectId", { length: 36 })
      .notNull()
      .references(() => flowProjects.id),
    name: varchar("name", { length: 80 }).notNull(),
    color: varchar("color", { length: 16 }).default("#2d6bea").notNull(),
    createdByUserId: int("createdByUserId")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => [
    unique("data_tag_project_name_unique").on(table.projectId, table.name),
  ]
);

export const projectPlugins = mysqlTable(
  "project_plugin",
  {
    id: varchar("id", { length: 36 }).primaryKey(),
    projectId: varchar("projectId", { length: 36 })
      .notNull()
      .references(() => flowProjects.id),
    name: varchar("name", { length: 160 }).notNull(),
    pluginType: mysqlEnum("pluginType", [
      "transform",
      "connector",
      "visualization",
    ]).notNull(),
    version: varchar("version", { length: 64 }).notNull(),
    configJson: json("configJson").notNull(),
    status: mysqlEnum("status", ["enabled", "disabled"])
      .default("enabled")
      .notNull(),
    createdByUserId: int("createdByUserId")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => [
    unique("project_plugin_project_name_unique").on(
      table.projectId,
      table.name
    ),
    index("project_plugin_project_updated_idx").on(
      table.projectId,
      table.updatedAt
    ),
  ]
);

/** Durable creation receipts contain hashes and identifiers, never raw submitted configuration. */
export const workflowCreationRequests = mysqlTable(
  "workflow_creation_request",
  {
    id: varchar("id", { length: 36 }).primaryKey(),
    actorUserId: int("actorUserId").notNull(),
    // Keep the original scope and result identifiers after archival/deletion.
    // A replay must report the previous result's state, never create a new one.
    projectId: varchar("projectId", { length: 36 }),
    requestKind: mysqlEnum("requestKind", ["global", "project", "duplicate"]).notNull(),
    requestKeyHash: varchar("requestKeyHash", { length: 64 }).notNull(),
    payloadHash: varchar("payloadHash", { length: 64 }).notNull(),
    workflowId: varchar("workflowId", { length: 36 }).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => [
    foreignKey({name:"workflow_creation_request_actor_fk",columns:[table.actorUserId],foreignColumns:[users.id]}).onDelete("cascade"),
    unique("workflow_creation_request_identity_unique").on(
      table.actorUserId,
      table.requestKeyHash
    ),
  ]
);

export const resourceCreationRequests = mysqlTable(
  "resource_creation_request",
  {
    id: varchar("id", { length: 36 }).primaryKey(),
    actorUserId: int("actorUserId").notNull(),
    projectId: varchar("projectId", { length: 36 }).notNull(),
    resourceKind: mysqlEnum("resourceKind", [
      "source",
      "asset",
      "udf",
      "tag",
      "plugin",
    ]).notNull(),
    requestKeyHash: varchar("requestKeyHash", { length: 64 }).notNull(),
    payloadHash: varchar("payloadHash", { length: 64 }).notNull(),
    resourceId: varchar("resourceId", { length: 36 }).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => [
    foreignKey({name:"resource_creation_request_actor_fk",columns:[table.actorUserId],foreignColumns:[users.id]}).onDelete("cascade"),
    foreignKey({name:"resource_creation_request_project_fk",columns:[table.projectId],foreignColumns:[flowProjects.id]}).onDelete("cascade"),
    unique("resource_creation_request_identity_unique").on(
      table.actorUserId,
      table.projectId,
      table.resourceKind,
      table.requestKeyHash
    ),
  ]
);

/** Immutable, project-scoped dataflow run audit separate from general workflow runs. */
export const projectImportBatches = mysqlTable("project_import_batch", {
  id: varchar("id", { length: 36 }).primaryKey(),
  ownerUserId: int("ownerUserId").notNull().references(() => users.id),
  revision: int("revision").notNull(),
  fileHash: varchar("fileHash", { length: 64 }).notNull(),
  issues: json("issues").notNull(),
  updatedAt: timestamp("updatedAt", { fsp: 3 }).defaultNow().notNull(),
}, table => [index("project_import_owner_updated").on(table.ownerUserId, table.updatedAt)]);

export const projectImportRows = mysqlTable("project_import_row", {
  batchId: varchar("batchId", { length: 36 }).notNull().references(() => projectImportBatches.id, { onDelete: "cascade" }),
  rowNumber: int("rowNumber").notNull(),
  recordJson: json("recordJson").notNull(),
  projectId: varchar("projectId", { length: 36 }),
  error: varchar("error", { length: 320 }),
}, table => [primaryKey({ columns: [table.batchId, table.rowNumber] })]);

export const dataflowManualReceipts = mysqlTable("dataflow_manual_receipt", {
  id: varchar("id", { length: 64 }).primaryKey(),
  payloadHash: varchar("payloadHash", { length: 64 }).notNull(),
  runId: varchar("runId", { length: 36 }).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, table => [unique("dataflow_manual_receipt_run").on(table.runId)]);

export const dataflowRuns = mysqlTable(
  "dataflow_run",
  {
    id: varchar("id", { length: 36 }).primaryKey(),
    projectId: varchar("projectId", { length: 36 })
      .notNull()
      .references(() => flowProjects.id),
    workflowId: varchar("workflowId", { length: 36 })
      .notNull()
      .references(() => workflows.id),
    triggerType: mysqlEnum("triggerType", ["manual", "schedule"])
      .default("manual")
      .notNull(),
    /** Trusted task UID plus UTC minute bucket; null for manual runs. */
    scheduleBucket: varchar("scheduleBucket", { length: 96 }),
    status: mysqlEnum("status", [
      "queued",
      "running",
      "success",
      "failed",
      "cancelled",
    ])
      .default("queued")
      .notNull(),
    definitionSnapshotJson: json("definitionSnapshotJson").notNull(),
    executionPlanJson: json("executionPlanJson"),
    executionPlanHash: varchar("executionPlanHash", { length: 64 }),
    executionSource: varchar("executionSource", { length: 24 }),
    definitionVersion: int("definitionVersion"),
    requestId: varchar("requestId", { length: 100 }),
    checkpointJson: json("checkpointJson"),
    watermarkInputJson: json("watermarkInputJson"),
    watermarkOutputJson: json("watermarkOutputJson"),
    inputJson: json("inputJson").notNull(),
    outputJson: json("outputJson"),
    errorJson: json("errorJson"),
    cancellationJson: json("cancellationJson"),
    /** Server-derived permission checked when this run was admitted. */
    admissionPermission: varchar("admissionPermission", { length: 32 }),
    startedAt: timestamp("startedAt"),
    finishedAt: timestamp("finishedAt"),
    durationMs: int("durationMs"),
    triggeredByUserId: int("triggeredByUserId").references(() => users.id),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => [
    index("dataflow_run_project_created_idx").on(
      table.projectId,
      table.createdAt
    ),
    index("dataflow_run_workflow_created_idx").on(
      table.workflowId,
      table.createdAt
    ),
    unique("dataflow_run_schedule_bucket_unique").on(
      table.workflowId,
      table.scheduleBucket
    ),
  ]
);

export const dataflowRunJobs = mysqlTable(
  "dataflow_run_job",
  {
    id: varchar("id", { length: 36 }).primaryKey(),
    runId: varchar("runId", { length: 36 })
      .notNull()
      .references(() => dataflowRuns.id, { onDelete: "cascade" }),
    status: mysqlEnum("status", [
      "queued",
      "leased",
      "completed",
      "failed",
      "cancelled",
    ])
      .default("queued")
      .notNull(),
    attempt: int("attempt").default(0).notNull(),
    maxAttempts: int("maxAttempts").default(3).notNull(),
    availableAt: timestamp("availableAt").defaultNow().notNull(),
    leaseToken: varchar("leaseToken", { length: 48 }),
    leaseExpiresAt: timestamp("leaseExpiresAt"),
    workerId: varchar("workerId", { length: 96 }),
    resultJson: json("resultJson"),
    lastErrorJson: json("lastErrorJson"),
    requestId: varchar("requestId", { length: 100 }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    finishedAt: timestamp("finishedAt"),
  },
  table => [
    unique("dataflow_run_job_run_unique").on(table.runId),
    index("dataflow_run_job_claim_idx").on(
      table.status,
      table.availableAt,
      table.leaseExpiresAt
    ),
  ]
);

export const dataflowNodeRuns = mysqlTable(
  "dataflow_node_run",
  {
    id: varchar("id", { length: 36 }).primaryKey(),
    runId: varchar("runId", { length: 36 })
      .notNull()
      .references(() => dataflowRuns.id, { onDelete: "cascade" }),
    nodeId: varchar("nodeId", { length: 120 }).notNull(),
    sequenceNo: int("sequenceNo").notNull(),
    nodeType: varchar("nodeType", { length: 64 }).notNull(),
    status: mysqlEnum("status", ["running", "success", "failed", "skipped", "cancelled"])
      .default("running")
      .notNull(),
    attempt: int("attempt").default(1).notNull(),
    inputJson: json("inputJson"),
    outputJson: json("outputJson"),
    errorJson: json("errorJson"),
    inputArtifactsJson: json("inputArtifactsJson"),
    outputArtifactsJson: json("outputArtifactsJson"),
    metricsJson: json("metricsJson"),
    jobLeaseToken: varchar("jobLeaseToken", { length: 48 }),
    rowCount: int("rowCount"),
    requestId: varchar("requestId", { length: 100 }),
    startedAt: timestamp("startedAt").defaultNow().notNull(),
    finishedAt: timestamp("finishedAt"),
    durationMs: int("durationMs"),
  },
  table => [
    unique("dataflow_node_run_run_node_unique").on(table.runId, table.nodeId),
    unique("dataflow_node_run_run_sequence_unique").on(
      table.runId,
      table.sequenceNo
    ),
    index("dataflow_node_run_status_idx").on(table.runId, table.status),
  ]
);

export const dataflowDatasetArtifacts = mysqlTable(
  "dataflow_dataset_artifact",
  {
    id: varchar("id", { length: 36 }).primaryKey(),
    runId: varchar("runId", { length: 36 })
      .notNull()
      .references(() => dataflowRuns.id, { onDelete: "cascade" }),
    nodeRunId: varchar("nodeRunId", { length: 36 })
      .notNull()
      .references(() => dataflowNodeRuns.id, { onDelete: "cascade" }),
    nodeId: varchar("nodeId", { length: 120 }).notNull(),
    schemaJson: json("schemaJson").notNull(),
    schemaHash: varchar("schemaHash", { length: 64 }).notNull(),
    storageRef: varchar("storageRef", { length: 512 }).notNull(),
    format: mysqlEnum("format", ["inline_json", "json", "parquet", "csv", "ndjson"])
      .default("inline_json")
      .notNull(),
    dataJson: json("dataJson"),
    partitionJson: json("partitionJson"),
    rowCount: int("rowCount").default(0).notNull(),
    byteCount: int("byteCount").default(0).notNull(),
    watermarkJson: json("watermarkJson"),
    sampleJson: json("sampleJson"),
    expiresAt: timestamp("expiresAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => [
    unique("dataflow_dataset_artifact_node_run_unique").on(table.nodeRunId),
    unique("dataflow_dataset_artifact_run_node_unique").on(
      table.runId,
      table.nodeId
    ),
    index("dataflow_dataset_artifact_run_idx").on(table.runId, table.createdAt),
  ]
);

export const dataflowLineageEdges = mysqlTable(
  "dataflow_lineage_edge",
  {
    id: varchar("id", { length: 36 }).primaryKey(),
    runId: varchar("runId", { length: 36 })
      .notNull()
      .references(() => dataflowRuns.id, { onDelete: "cascade" }),
    sourceArtifactId: varchar("sourceArtifactId", { length: 36 })
      .notNull()
      .references(() => dataflowDatasetArtifacts.id, { onDelete: "cascade" }),
    targetArtifactId: varchar("targetArtifactId", { length: 36 })
      .notNull()
      .references(() => dataflowDatasetArtifacts.id, { onDelete: "cascade" }),
    nodeRunId: varchar("nodeRunId", { length: 36 })
      .notNull()
      .references(() => dataflowNodeRuns.id, { onDelete: "cascade" }),
    columnMappingJson: json("columnMappingJson"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => [
    unique("dataflow_lineage_edge_unique").on(
      table.sourceArtifactId,
      table.targetArtifactId,
      table.nodeRunId
    ),
    index("dataflow_lineage_edge_run_idx").on(table.runId, table.createdAt),
  ]
);

/** One hosted schedule per dataflow; task UID is the only trusted callback lookup key. */
export const dataflowSchedules = mysqlTable(
  "dataflow_schedule",
  {
    id: varchar("id", { length: 36 }).primaryKey(),
    projectId: varchar("projectId", { length: 36 })
      .notNull()
      .references(() => flowProjects.id),
    workflowId: varchar("workflowId", { length: 36 })
      .notNull()
      .references(() => workflows.id),
    cronExpression: varchar("cronExpression", { length: 96 }).notNull(),
    schedulerType: mysqlEnum("schedulerType", ["hosted", "internal"])
      .default("hosted")
      .notNull(),
    revision: int("revision").default(0).notNull(),
    nextRunAt: datetime("nextRunAt", { mode: "string" }),
    lastError: varchar("lastError", { length: 500 }),
    status: mysqlEnum("status", ["active", "paused", "deleted"])
      .default("paused")
      .notNull(),
    scheduleCronTaskUid: varchar("scheduleCronTaskUid", { length: 65 }),
    lastTriggeredAt: timestamp("lastTriggeredAt"),
    lastRunId: varchar("lastRunId", { length: 36 }).references(
      () => dataflowRuns.id
    ),
    createdByUserId: int("createdByUserId")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => [
    unique("dataflow_schedule_workflow_unique").on(table.workflowId),
    index("dataflow_schedule_due_idx").on(
      table.schedulerType,
      table.status,
      table.nextRunAt
    ),
    unique("dataflow_schedule_task_uid_unique").on(table.scheduleCronTaskUid),
    index("dataflow_schedule_project_status_idx").on(
      table.projectId,
      table.status
    ),
  ]
);

/** Immutable definition snapshots created on every edit, publish, and rollback. */
export const workflowVersions = mysqlTable(
  "workflow_version",
  {
    id: varchar("id", { length: 36 }).primaryKey(),
    workflowId: varchar("workflowId", { length: 36 })
      .notNull()
      .references(() => workflows.id),
    version: int("version").notNull(),
    name: varchar("name", { length: 160 }).notNull(),
    status: mysqlEnum("status", ["draft", "published"]).notNull(),
    definitionJson: json("definitionJson").notNull(),
    executionPlanJson: json("executionPlanJson"),
    executionPlanHash: varchar("executionPlanHash", { length: 64 }),
    changeSource: mysqlEnum("changeSource", [
      "created",
      "updated",
      "published",
      "unpublished",
      "rolled_back",
    ]).notNull(),
    restoredFromVersion: int("restoredFromVersion"),
    createdByUserId: int("createdByUserId").references(() => users.id),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => [
    unique("workflow_version_workflow_version_unique").on(
      table.workflowId,
      table.version
    ),
    index("workflow_version_workflow_created_idx").on(
      table.workflowId,
      table.createdAt
    ),
  ]
);

export const workflowTestScenarios = mysqlTable(
  "workflow_test_scenario",
  {
    id: varchar("id", { length: 36 }).primaryKey(),
    workflowId: varchar("workflowId", { length: 36 }).notNull(),
    name: varchar("name", { length: 120 }).notNull(),
    revision: int("revision").notNull().default(1),
    inputJson: longtext("inputJson").notNull(),
    assertionsJson: longtext("assertionsJson").notNull(),
    createdByUserId: int("createdByUserId").notNull(),
    updatedByUserId: int("updatedByUserId").notNull(),
    createdAt: timestamp("createdAt", { fsp: 3 }).notNull().defaultNow(),
    updatedAt: timestamp("updatedAt").notNull().defaultNow().onUpdateNow(),
  },
  table => [
    foreignKey({
      name: "wf_test_scenario_workflow_fk",
      columns: [table.workflowId],
      foreignColumns: [workflows.id],
    }).onDelete("cascade"),
    index("wf_test_scenario_workflow_updated_idx").on(table.workflowId, table.updatedAt, table.id),
  ]
);

export const workflowTestScenarioRuns = mysqlTable(
  "workflow_test_scenario_run",
  {
    id: varchar("id", { length: 36 }).primaryKey(),
    scenarioId: varchar("scenarioId", { length: 36 }).notNull(),
    scenarioRevision: int("scenarioRevision").notNull(),
    workflowId: varchar("workflowId", { length: 36 }).notNull(),
    flowType: mysqlEnum("flowType", ["state", "control", "data"]).notNull(),
    definitionVersion: int("definitionVersion").notNull(),
    scenarioName: varchar("scenarioName", { length: 120 }).notNull(),
    inputJson: longtext("inputJson").notNull(),
    assertionsJson: longtext("assertionsJson").notNull(),
    requestedByUserId: int("requestedByUserId").notNull(),
    runId: varchar("runId", { length: 64 }),
    resultJson: longtext("resultJson"),
    createdAt: timestamp("createdAt", { fsp: 3 }).notNull().defaultNow(),
  },
  table => [
    foreignKey({
      name: "wf_test_scenario_run_scenario_fk",
      columns: [table.scenarioId],
      foreignColumns: [workflowTestScenarios.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "wf_test_scenario_run_workflow_fk",
      columns: [table.workflowId],
      foreignColumns: [workflows.id],
    }).onDelete("cascade"),
    index("wf_test_scenario_run_workflow_version_idx").on(
      table.workflowId,
      table.definitionVersion,
      table.createdAt,
      table.id
    ),
    index("wf_test_scenario_run_scenario_idx").on(table.scenarioId, table.createdAt, table.id),
  ]
);

/** Per-recipient failed-run notifications; access never depends on another tenant's records. */
export const workflowRunAlerts = mysqlTable(
  "workflow_run_alert",
  {
    id: varchar("id", { length: 36 }).primaryKey(),
    workflowId: varchar("workflowId", { length: 36 })
      .notNull()
      .references(() => workflows.id),
    runId: varchar("runId", { length: 36 })
      .notNull()
      .references(() => workflowRuns.id),
    recipientUserId: int("recipientUserId")
      .notNull()
      .references(() => users.id),
    severity: mysqlEnum("severity", ["warning", "critical"])
      .default("critical")
      .notNull(),
    summary: varchar("summary", { length: 320 }).notNull(),
    detailsJson: json("detailsJson"),
    readAt: timestamp("readAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => [
    index("workflow_run_alert_recipient_idx").on(
      table.recipientUserId,
      table.readAt,
      table.createdAt
    ),
    index("workflow_run_alert_workflow_idx").on(
      table.workflowId,
      table.createdAt
    ),
  ]
);

/** Private, user-owned node templates that can be inserted into any authorized workflow. */
export const workflowNodeTemplates = mysqlTable(
  "workflow_node_template",
  {
    id: varchar("id", { length: 36 }).primaryKey(),
    ownerUserId: int("ownerUserId")
      .notNull()
      .references(() => users.id),
    name: varchar("name", { length: 160 }).notNull(),
    description: varchar("description", { length: 500 }),
    nodeType: varchar("nodeType", { length: 48 }).notNull(),
    configJson: json("configJson").notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => [
    index("workflow_node_template_owner_updated_idx").on(
      table.ownerUserId,
      table.updatedAt
    ),
  ]
);

/** Private, user-owned executable definitions referenced by subflow nodes. */
export const workflowSubflows = mysqlTable(
  "workflow_subflow",
  {
    id: varchar("id", { length: 36 }).primaryKey(),
    ownerUserId: int("ownerUserId")
      .notNull()
      .references(() => users.id),
    name: varchar("name", { length: 160 }).notNull(),
    description: varchar("description", { length: 500 }),
    definitionJson: json("definitionJson").notNull(),
    isEnabled: boolean("isEnabled").default(true).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  },
  table => [
    index("workflow_subflow_owner_updated_idx").on(
      table.ownerUserId,
      table.updatedAt
    ),
  ]
);

export const authorizationAuditLogs = mysqlTable(
  "authorization_audit_log",
  {
    id: varchar("id", { length: 36 }).primaryKey(),
    actorUserId: int("actorUserId").references(() => users.id),
    targetUserId: int("targetUserId").references(() => users.id),
    action: mysqlEnum("action", [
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
    ]).notNull(),
    resourceType: varchar("resourceType", { length: 64 }),
    resourceId: varchar("resourceId", { length: 64 }),
    detailsJson: json("detailsJson"),
    requestId: varchar("requestId", { length: 100 }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => [
    index("auth_audit_actor_idx").on(table.actorUserId, table.createdAt),
    index("auth_audit_resource_idx").on(
      table.resourceType,
      table.resourceId,
      table.createdAt
    ),
    index("auth_audit_created_idx").on(table.createdAt),
  ]
);

export type User = typeof users.$inferSelect;
export type InsertUser = typeof users.$inferInsert;

export const assistantAgents = mysqlTable("assistant_agent", {
  id: varchar("id", { length: 64 }).primaryKey(),
  draftJson: json("draftJson").notNull(),
  draftVersion: int("draftVersion").notNull(),
  publishedJson: json("publishedJson"),
  publishedVersion: int("publishedVersion").default(0).notNull(),
  updatedByUserId: int("updatedByUserId").references(() => users.id, { onDelete: "set null" }),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

export const assistantActionReceipts = mysqlTable("assistant_action_receipt", {
  id: varchar("id", { length: 36 }).primaryKey(),
  payloadHash: varchar("payloadHash", { length: 64 }).notNull(),
  message: varchar("message", { length: 320 }),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});

export const assistantSessions = mysqlTable("assistant_session", {
  id: varchar("id", { length: 36 }).primaryKey(),
  ownerUserId: int("ownerUserId").notNull().references(() => users.id, { onDelete: "cascade" }),
  agentId: varchar("agentId", { length: 64 }).notNull().references(() => assistantAgents.id),
  trial: boolean("trial").notNull(),
  title: varchar("title", { length: 160 }).notNull(),
  projectId: varchar("projectId", { length: 64 }),
  workflowId: varchar("workflowId", { length: 64 }),
  configVersion: int("configVersion").notNull(),
  configJson: json("configJson").notNull(),
  revision: int("revision").default(0).notNull(),
  taskJson: json("taskJson"),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => {
  const newest = sql`${sql.identifier(table.updatedAt.name)} DESC`;
  return [
    index("assistant_history_owner_idx").on(table.ownerUserId, table.trial, newest, table.id),
    index("assistant_history_project_idx").on(table.ownerUserId, table.trial, table.projectId, newest, table.id),
    index("assistant_history_agent_idx").on(table.ownerUserId, table.trial, table.agentId, newest, table.id),
    index("assistant_history_project_agent_idx").on(table.ownerUserId, table.trial, table.projectId, table.agentId, newest, table.id),
  ];
});

export const assistantTurns = mysqlTable("assistant_turn", {
  id: varchar("id", { length: 36 }).primaryKey(),
  sessionId: varchar("sessionId", { length: 36 }).notNull().references(() => assistantSessions.id, { onDelete: "cascade" }),
  requestId: varchar("requestId", { length: 100 }).notNull(),
  payloadHash: varchar("payloadHash", { length: 64 }).notNull(),
  revision: int("revision").notNull(),
  messagesJson: json("messagesJson").notNull(),
  taskJson: json("taskJson"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, table => [
  unique("assistant_turn_request_unique").on(table.sessionId, table.requestId),
  unique("assistant_turn_revision_unique").on(table.sessionId, table.revision),
]);

export * from "./assistant-job-schema";
export * from "./data-connector-schema";
export * from "./directory-import-schema";
export * from "./workflow-run-link-schema";
