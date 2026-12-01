import { canCancelDataflowRun } from "./dataflow-run-control";
import { connectorVersionList } from "./versioned-data-connectors";
import { dataflowSchemaFields } from "../shared/dataflow-input-fields";
import { dataflowRunSnapshot } from "../shared/dataflow-run-view";
import { decodeWorkbenchPageCursor, encodeWorkbenchPageCursor } from "./workbench-pagination";
import { dataAssetReadiness } from "../shared/data-source-capabilities";
import { assertDataflowResourcesReady } from "./dataflow-resource-readiness";
import { builtinDataFunctionChoice } from "../shared/builtin-data-functions";
import { createHash, randomUUID } from "node:crypto";
import { canonicalResourcePayload } from "../shared/resource-creation";
import type { Request, Response } from "express";
import mysql from "mysql2/promise";
import { TRPCError } from "@trpc/server";
import { createProjectResource } from "./resource-create-transaction";
import { getProjectAccess, type ProjectUser } from "./project-service";
import { lockActiveProject } from "./project-lifecycle-lock";
import {
  createHeartbeatJob,
  deleteHeartbeatJob,
  updateHeartbeatJob,
} from "./_core/heartbeat";
import { sdk } from "./_core/sdk";
import { currentRequestId } from "./_core/http-security";
import { assertWorkflowExecutionPlan, type WorkflowExecutionPlan } from "./workflow-compiler";
import { resolveWorkflowExecutionSource } from "../shared/workflow-execution-source";
import { assertRunPreflightRevision } from "./workflow-run-revision";
import { getWorkflowAccess } from "./iam-service";
import {
  assertScenarioSampleRows, assertWorkflowScenarioDefinitionSafe, assertWorkflowScenarioDraft,
  scenarioDataflowSource, scenarioSourceAssetId,
} from "./workflow-scenario-policy";
import { probeSafeHttpEndpoint } from "./workflow-engine";
import { resolveExternalSecret } from "./service-endpoint-service";
import { normalizeRows } from "./dataflow-dataset-rows";
import { readDataflowRows, type ArtifactIndex } from "./dataflow-artifact-store";
import {
  advanceNativeDataflowSchedule,
  changeNativeDataflowSchedule,
  isTransientScheduleError,
  lockNativeScheduleAdmission,
  saveNativeDataflowSchedule,
  ScheduleSupersededError,
  validateDataflowScheduleCron,
  type NativeScheduleAdmission,
} from "./dataflow-schedule";
import { compileDataflowExecutionPlan, type JsonRecord, db, parseJson, connectorAllowedHost, id, dataflowWorkerId } from "./dataflow-execution";
export { compileDataflowExecutionPlan, runDataflowJobOnce, injectDataflowWorkerFault, type DataflowWorkerFaultPoint } from "./dataflow-execution";

type ResourceKind = "source" | "asset" | "udf" | "tag" | "plugin";
type DataflowUser = ProjectUser;

async function recordScheduleAudit(input: {
  actorUserId: number;
  resourceId: string;
  projectId: string;
  workflowId: string;
  cronExpression: string;
}) {
  await db().query(
    "INSERT INTO authorization_audit_log (id,actorUserId,targetUserId,action,resourceType,resourceId,detailsJson) VALUES (?,?,?,?,?,?,?)",
    [
      randomUUID(),
      input.actorUserId,
      null,
      "user_updated",
      "dataflow_schedule",
      input.resourceId,
      JSON.stringify({
        operation: "draft_saved",
        projectId: input.projectId,
        workflowId: input.workflowId,
        cronExpression: input.cronExpression,
      }),
    ]
  );
}

async function requireProjectAccess(
  user: DataflowUser,
  projectId: string,
  mode: "view" | "edit" | "run"
) {
  const access = await getProjectAccess(user, projectId, {
    includeArchived: mode === "view",
  });
  const permission =
    mode === "view"
      ? "project:view"
      : mode === "edit"
        ? "project:workflow:edit"
        : "project:workflow:run";
  if (!access.exists || !access.permissions.has(permission))
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "项目不存在或当前账号无权执行此数据资源操作。",
    });
  return access;
}

function assertNoInlineSecret(value: unknown) {
  const serialized = JSON.stringify(value ?? {}).toLowerCase();
  if (/(password|passwd|secret|token|api[_-]?key)\s*["':=]/.test(serialized))
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "连接配置不得包含明文凭据；请使用凭据引用字段。",
    });
}

function cleanSource(row: mysql.RowDataPacket) {
  const { credentialRef, connectionJson, ...source } = row;
  const connection = parseJson(connectionJson, {}) as JsonRecord;
  const {
    password: _password,
    token: _token,
    secret: _secret,
    apiKey: _apiKey,
    ...safeConnection
  } = connection;
  return {
    ...source,
    connection: safeConnection,
    hasCredentialRef: Boolean(credentialRef),
  };
}

export async function listDataResourceOptions(
  user: DataflowUser,
  projectId: string,
  { includeAssetMetadata = false } = {}
) {
  await requireProjectAccess(user, projectId, "view");
  const [versions, assets, sources, udfs] = await Promise.all([
    connectorVersionList(user, projectId),
    db().query<mysql.RowDataPacket[]>(
      "SELECT a.id,a.name,a.schemaJson,a.sourceId,a.status,s.id AS matchedSourceId,s.sourceType,s.status AS sourceStatus,s.connectionJson FROM data_asset a LEFT JOIN data_source s ON s.id=a.sourceId AND s.projectId=a.projectId WHERE a.projectId=? AND a.status='active' ORDER BY a.name,a.id",
      [projectId]
    ),
    db().query<mysql.RowDataPacket[]>(
      "SELECT id,name FROM data_source WHERE projectId=? AND status='verified' AND sourceType='jdbc' AND JSON_UNQUOTE(JSON_EXTRACT(connectionJson,'$.endpoint')) LIKE 'mysql://%' ORDER BY name,id",
      [projectId]
    ),
    db().query<mysql.RowDataPacket[]>(
      "SELECT id,name,udfType,artifactRef FROM data_udf WHERE projectId=? AND status='approved' ORDER BY name,id",
      [projectId]
    ),
  ]);
  const options = (rows: mysql.RowDataPacket[]) =>
    rows.map(row => ({
      value: String(row.id),
      label: `${String(row.name)}（${String(row.id).slice(0, 8)}）`,
    }));
  return {
    assets: assets[0].map(row => {
      const readiness = dataAssetReadiness(
        { name: row.name, sourceId: row.sourceId, status: row.status },
        row.matchedSourceId
          ? {
              sourceType: row.sourceType,
              status: row.sourceStatus,
              connection: parseJson(row.connectionJson, {}) as JsonRecord,
            }
          : undefined
      );
      const option = options([row])[0];
      const enabled = readiness.ready || versions.items.some(v=>v.assetId===row.id && v.kind!=="receipt_write" && v.enabled);
      return {
        ...option, label: option.label + (enabled ? "" : " · 暂不可读取"),
        ...(includeAssetMetadata ? { name: String(row.name), nativeReadable: readiness.ready } : {}),
        fields: dataflowSchemaFields(parseJson(row.schemaJson, [])),
        disabled: !enabled, ...(!enabled ? { reason: readiness.message } : {}),
      };
    }),
    connectorVersions: versions.items,
    sources: options(sources[0]),
    udfs: udfs[0].map(row =>
      builtinDataFunctionChoice({
        id: String(row.id),
        name: String(row.name),
        udfType: String(row.udfType),
        artifactRef: row.artifactRef,
      })
    ),
  };
}

export async function listDataResources(user: DataflowUser, projectId: string) {
  await requireProjectAccess(user, projectId, "view");
  const [sources, assets, udfs, tags, plugins] = await Promise.all([
    db().query<mysql.RowDataPacket[]>(
      "SELECT * FROM data_source WHERE projectId=? ORDER BY updatedAt DESC",
      [projectId]
    ),
    db().query<mysql.RowDataPacket[]>(
      "SELECT a.*,s.name AS sourceName FROM data_asset a LEFT JOIN data_source s ON s.id=a.sourceId WHERE a.projectId=? ORDER BY a.updatedAt DESC",
      [projectId]
    ),
    db().query<mysql.RowDataPacket[]>(
      "SELECT * FROM data_udf WHERE projectId=? ORDER BY updatedAt DESC",
      [projectId]
    ),
    db().query<mysql.RowDataPacket[]>(
      "SELECT * FROM data_tag WHERE projectId=? ORDER BY name",
      [projectId]
    ),
    db().query<mysql.RowDataPacket[]>(
      "SELECT * FROM project_plugin WHERE projectId=? ORDER BY updatedAt DESC",
      [projectId]
    ),
  ]);
  return {
    sources: sources[0].map(cleanSource),
    assets: assets[0].map(row => ({
      ...row,
      schema: parseJson(row.schemaJson, []),
      sample: normalizeRows(parseJson(row.sampleJson, []), 200),
      schemaJson: undefined,
      sampleJson: undefined,
    })),
    udfs: udfs[0].map(row => ({
      ...row,
      params: parseJson(row.paramsJson, []),
      paramsJson: undefined,
    })),
    tags: tags[0],
    plugins: plugins[0].map(row => ({
      ...row,
      config: parseJson(row.configJson, {}),
      configJson: undefined,
    })),
  };
}

export async function createDataSource(
  user: DataflowUser,
  input: {
    projectId: string;
    name: string;
    sourceType: "jdbc" | "api" | "file" | "inline";
    connection: JsonRecord;
    credentialRef?: string;
    requestKey?: string;
  }
) {
  assertNoInlineSecret(input.connection);
  const value = {
    name: input.name.trim(),
    sourceType: input.sourceType,
    connection: input.connection,
    credentialRef: input.credentialRef?.trim() || null,
  };
  return createProjectResource(user, {
    projectId: input.projectId,
    kind: "source",
    requestKey: input.requestKey,
    payload: value,
    auditDetails: { sourceType: value.sourceType },
    create: async (connection, resourceId) => {
      await connection.query(
        "INSERT INTO data_source (id,projectId,name,sourceType,connectionJson,credentialRef,status,lastTestedAt,createdByUserId) VALUES (?,?,?,?,?,?,'draft',NULL,?)",
        [
          resourceId,
          input.projectId,
          value.name,
          value.sourceType,
          JSON.stringify(value.connection),
          value.credentialRef,
          user.id,
        ]
      );
    },
  });
}

export async function updateDataSource(
  user: DataflowUser,
  input: {
    projectId: string;
    sourceId: string;
    name?: string;
    status?: "draft" | "disabled";
    connection?: JsonRecord;
    credentialRef?: string | null;
  }
) {
  await requireProjectAccess(user, input.projectId, "edit");
  if (input.connection) assertNoInlineSecret(input.connection);
  const [rows] = await db().query<mysql.RowDataPacket[]>(
    "SELECT * FROM data_source WHERE id=? AND projectId=? LIMIT 1",
    [input.sourceId, input.projectId]
  );
  if (!rows[0]) throw new Error("数据源不存在或不属于当前项目。 ");
  const current = rows[0];
  const configurationChanged =
    input.connection !== undefined || input.credentialRef !== undefined;
  // 停用优先于重新验证；修改停用源的连接也不能隐式恢复启用。
  const nextStatus = input.status === "disabled" ||
    (current.status === "disabled" && input.status !== "draft")
      ? "disabled"
      : configurationChanged ? "draft" : (input.status ?? current.status);
  await db().query(
    "UPDATE data_source SET name=?,status=?,connectionJson=?,credentialRef=?,lastTestedAt=CASE WHEN ? THEN NULL ELSE lastTestedAt END,updatedAt=NOW() WHERE id=? AND projectId=?",
    [
      input.name?.trim() || current.name,
      nextStatus,
      JSON.stringify(input.connection ?? parseJson(current.connectionJson, {})),
      input.credentialRef === undefined
        ? current.credentialRef
        : input.credentialRef?.trim() || null,
      configurationChanged,
      input.sourceId,
      input.projectId,
    ]
  );
  return true;
}

type DataSourceTestCategory =
  | "policy"
  | "configuration"
  | "dns"
  | "network"
  | "timeout"
  | "authentication"
  | "authorization"
  | "database"
  | "unsupported"
  | "stale_configuration"
  | "internal";

class DataSourceTestFailure extends Error {
  constructor(
    readonly category: DataSourceTestCategory,
    message: string,
    readonly evidence: JsonRecord = {}
  ) {
    super(message);
    this.name = "DataSourceTestFailure";
  }
}

function sourceConfigHash(
  sourceType: string,
  connection: unknown,
  credentialRef: unknown
) {
  return createHash("sha256")
    .update(
      JSON.stringify({
        sourceType,
        connection: connection ?? {},
        credentialRef: credentialRef ?? null,
      })
    )
    .digest("hex");
}

function classifyDataSourceTestError(error: unknown): DataSourceTestFailure {
  if (error instanceof DataSourceTestFailure) return error;
  const message = error instanceof Error ? error.message : String(error);
  if (/timed out|timeout|ETIMEDOUT|请求超时/i.test(message))
    return new DataSourceTestFailure("timeout", "连接测试超时。");
  if (/ENOTFOUND|EAI_AGAIN|getaddrinfo|DNS/i.test(message))
    return new DataSourceTestFailure("dns", "连接地址无法解析。");
  if (/ECONNREFUSED|ECONNRESET|EHOSTUNREACH|ENETUNREACH/i.test(message))
    return new DataSourceTestFailure("network", "目标网络连接失败。");
  if (/access denied|authentication|invalid password|1045/i.test(message))
    return new DataSourceTestFailure("authentication", "凭据认证失败。");
  if (
    /command denied|permission denied|not authorized|1142|42000/i.test(message)
  )
    return new DataSourceTestFailure(
      "authorization",
      "账号没有访问数据库的权限。"
    );
  if (/SecretRef|凭据引用|未配置|credential/i.test(message))
    return new DataSourceTestFailure("configuration", "凭据引用无效或未配置。");
  if (/unknown database|database .*does not exist|1049/i.test(message))
    return new DataSourceTestFailure("database", "数据库不存在或不可用。");
  return new DataSourceTestFailure("internal", "连接测试失败。");
}

async function executeDataSourceProbe(source: {
  sourceType: string;
  connection: JsonRecord;
  credentialRef: string | null;
}) {
  const connection = source.connection;
  if (source.sourceType === "inline")
    return {
      endpointHost: null,
      evidence: { probe: "inline_metadata", readOnly: true, verified: true },
      latencyMs: 0,
    };
  if (source.sourceType === "file")
    throw new DataSourceTestFailure(
      "unsupported",
      "文件数据源尚未启用服务端受控读取器。"
    );
  const endpoint = String(connection.endpoint ?? "").trim();
  if (!endpoint)
    throw new DataSourceTestFailure("configuration", "连接地址不能为空。");
  if (source.sourceType === "api") {
    let url: URL;
    try {
      url = new URL(endpoint);
    } catch {
      throw new DataSourceTestFailure(
        "configuration",
        "API 地址不是合法 URL。"
      );
    }
    const headers: Record<string, string> = {};
    if (source.credentialRef) {
      const token = resolveExternalSecret(source.credentialRef);
      headers[String(connection.authHeaderName ?? "Authorization")] =
        `${String(connection.authScheme ?? "Bearer")} ${token}`;
    }
    let probe;
    try {
      probe = await probeSafeHttpEndpoint(url.toString(), headers);
    } catch (error) {
      throw classifyDataSourceTestError(error);
    }
    if (probe.status === 401)
      throw new DataSourceTestFailure("authentication", "API 凭据认证失败.", {
        httpStatus: probe.status,
      });
    if (probe.status === 403)
      throw new DataSourceTestFailure(
        "authorization",
        "API 账号没有访问权限。",
        { httpStatus: probe.status }
      );
    if (probe.status < 200 || probe.status >= 300)
      throw new DataSourceTestFailure(
        "network",
        `API 探测返回 HTTP ${probe.status}。`,
        { httpStatus: probe.status }
      );
    return {
      endpointHost: probe.host,
      latencyMs: probe.latencyMs,
      evidence: {
        probe: "http_get",
        httpStatus: probe.status,
        responseBytes: probe.bytes,
        readOnly: true,
        verified: true,
      },
    };
  }
  if (source.sourceType === "jdbc") {
    let url: URL;
    try {
      url = new URL(endpoint);
    } catch {
      throw new DataSourceTestFailure(
        "configuration",
        "JDBC 地址不是合法 URL。"
      );
    }
    if (url.protocol !== "mysql:")
      throw new DataSourceTestFailure(
        "configuration",
        "JDBC 数据源测试目前仅支持 mysql:// 地址。"
      );
    const host = url.hostname.toLowerCase();
    if (!connectorAllowedHost(host))
      throw new DataSourceTestFailure(
        "policy",
        "JDBC 主机不在 DATA_CONNECTOR_ALLOWED_HOSTS 白名单中。",
        { host }
      );
    let credentials: JsonRecord = {};
    if (source.credentialRef) {
      const secret = resolveExternalSecret(source.credentialRef);
      try {
        credentials = JSON.parse(secret) as JsonRecord;
      } catch {
        throw new DataSourceTestFailure(
          "configuration",
          "JDBC SecretRef 必须是 JSON 凭据对象。",
          { host }
        );
      }
    }
    const startedAt = Date.now();
    let connectionHandle: mysql.Connection | undefined;
    try {
      connectionHandle = await mysql.createConnection({
        host,
        port: Number(url.port || 3306),
        database: url.pathname.replace(/^\//, "") || undefined,
        user: String(credentials.username ?? connection.username ?? ""),
        password: String(credentials.password ?? ""),
        connectTimeout: 8_000,
        ssl: connection.ssl === true ? {} : undefined,
      });
      await connectionHandle.query("SELECT 1 AS ok");
    } catch (error) {
      throw classifyDataSourceTestError(error);
    } finally {
      await connectionHandle?.end().catch(() => undefined);
    }
    return {
      endpointHost: host,
      latencyMs: Date.now() - startedAt,
      evidence: {
        probe: "mysql_select_1",
        host,
        port: Number(url.port || 3306),
        readOnly: true,
        verified: true,
      },
    };
  }
  throw new DataSourceTestFailure(
    "unsupported",
    `数据源类型 ${source.sourceType} 尚未启用测试器。`
  );
}

type ClaimedDataSourceTest = {
  id: string;
  projectId: string;
  sourceId: string;
  sourceType: string;
  sourceStatus: string;
  connection: JsonRecord;
  credentialRef: string | null;
  configHash: string;
  leaseToken: string;
  attempt: number;
  maxAttempts: number;
  requestId: string | null;
};

async function claimDataSourceTest(
  requestedJobId?: string
): Promise<ClaimedDataSourceTest | null> {
  const connection = await db().getConnection();
  try {
    await connection.beginTransaction();
    // An expired lease at the attempt limit can never be reclaimed. Finalize it
    // before selecting work so a crashed worker cannot leave a permanent lease.
    await connection.query(
      "UPDATE data_source_test_run SET status='failed',errorCategory='internal',errorJson=?,leaseToken=NULL,leaseExpiresAt=NULL,finishedAt=NOW() WHERE status='leased' AND leaseExpiresAt<NOW() AND attempt>=maxAttempts",
      [
        JSON.stringify({
          message: "数据源测试 Worker 租约过期且已达到最大尝试次数。",
        }),
      ]
    );
    const where = [
      "t.attempt<t.maxAttempts",
      "((t.status='queued' AND t.availableAt<=NOW()) OR (t.status='leased' AND t.leaseExpiresAt<NOW()))",
    ];
    const params: unknown[] = [];
    if (requestedJobId) {
      where.push("t.id=?");
      params.push(requestedJobId);
    }
    const [rows] = await connection.query<mysql.RowDataPacket[]>(
      `SELECT t.id,t.projectId,t.sourceId,t.sourceType,t.configHash,t.attempt,t.maxAttempts,t.requestId,
              t.status,s.connectionJson,s.credentialRef,s.status AS sourceStatus
         FROM data_source_test_run t JOIN data_source s ON s.id=t.sourceId AND s.projectId=t.projectId
        WHERE ${where.join(" AND ")}
        ORDER BY t.availableAt,t.createdAt LIMIT 1 FOR UPDATE SKIP LOCKED`,
      params
    );
    const row = rows[0];
    if (!row) {
      await connection.commit();
      return null;
    }
    const token = randomUUID().replaceAll("-", "").slice(0, 48);
    const [claimed] = await connection.query<mysql.ResultSetHeader>(
      `UPDATE data_source_test_run SET status='leased',attempt=attempt+1,leaseToken=?,leaseExpiresAt=DATE_ADD(NOW(),INTERVAL 60 SECOND),workerId=?,startedAt=COALESCE(startedAt,NOW())
        WHERE id=? AND ((status='queued' AND availableAt<=NOW()) OR (status='leased' AND leaseExpiresAt<NOW()))`,
      [token, dataflowWorkerId, row.id]
    );
    if (!claimed.affectedRows) {
      await connection.rollback();
      return null;
    }
    await connection.commit();
    return {
      id: String(row.id),
      projectId: String(row.projectId),
      sourceId: String(row.sourceId),
      sourceType: String(row.sourceType),
      sourceStatus: String(row.sourceStatus),
      connection: parseJson(row.connectionJson, {}) as JsonRecord,
      credentialRef: row.credentialRef ? String(row.credentialRef) : null,
      configHash: String(row.configHash),
      leaseToken: token,
      attempt: Number(row.attempt ?? 0) + 1,
      maxAttempts: Number(row.maxAttempts ?? 2),
      requestId: row.requestId ? String(row.requestId) : null,
    };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function processDataSourceTest(job: ClaimedDataSourceTest) {
  const startedAt = Date.now();
  try {
    if (job.sourceStatus === "disabled")
      throw new DataSourceTestFailure(
        "stale_configuration",
        "数据源已停用，本次连接测试不会恢复启用状态。"
      );
    const result = await executeDataSourceProbe(job);
    const connection = await db().getConnection();
    try {
      await connection.beginTransaction();
      const [sourceRows] = await connection.query<mysql.RowDataPacket[]>(
        "SELECT connectionJson,credentialRef,sourceType,status FROM data_source WHERE id=? AND projectId=? LIMIT 1 FOR UPDATE",
        [job.sourceId, job.projectId]
      );
      const source = sourceRows[0];
      const currentHash = source
        ? sourceConfigHash(
            source.sourceType,
            parseJson(source.connectionJson, {}),
            source.credentialRef
          )
        : "";
      if (
        !source ||
        source.status === "disabled" ||
        currentHash !== job.configHash
      )
        throw new DataSourceTestFailure(
          "stale_configuration",
          "数据源配置或启用状态在测试期间发生变化，本次结果不改变数据源状态。",
          { configChanged: true }
        );
      const [updated] = await connection.query<mysql.ResultSetHeader>(
        "UPDATE data_source_test_run SET status='success',endpointHost=?,evidenceJson=?,errorCategory=NULL,errorJson=NULL,latencyMs=?,leaseToken=NULL,leaseExpiresAt=NULL,finishedAt=NOW() WHERE id=? AND status='leased' AND leaseToken=?",
        [
          result.endpointHost,
          JSON.stringify(result.evidence),
          result.latencyMs ?? Date.now() - startedAt,
          job.id,
          job.leaseToken,
        ]
      );
      if (!updated.affectedRows) throw new Error("数据源测试 Job 租约已失效。");
      await connection.query(
        "UPDATE data_source SET status='verified',lastTestedAt=NOW(),updatedAt=NOW() WHERE id=? AND projectId=?",
        [job.sourceId, job.projectId]
      );
      await connection.commit();
      return true;
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  } catch (error) {
    const failure = classifyDataSourceTestError(error);
    const retryable =
      ["dns", "network", "timeout"].includes(failure.category) &&
      job.attempt < job.maxAttempts;
    const connection = await db().getConnection();
    try {
      await connection.beginTransaction();
      const [updated] = await connection.query<mysql.ResultSetHeader>(
        `UPDATE data_source_test_run SET status=?,errorCategory=?,errorJson=?,availableAt=IF(?='queued',DATE_ADD(NOW(),INTERVAL 5 SECOND),availableAt),leaseToken=NULL,leaseExpiresAt=NULL,finishedAt=IF(?='failed',NOW(),NULL),latencyMs=? WHERE id=? AND status='leased' AND leaseToken=?`,
        [
          retryable ? "queued" : "failed",
          failure.category,
          JSON.stringify({ message: failure.message, ...failure.evidence }),
          retryable ? "queued" : "failed",
          retryable ? "queued" : "failed",
          Date.now() - startedAt,
          job.id,
          job.leaseToken,
        ]
      );
      if (!updated.affectedRows)
        throw new Error("数据源测试失败处理时租约已失效。");
      await connection.commit();
    } catch (releaseError) {
      await connection.rollback();
      throw releaseError;
    } finally {
      connection.release();
    }
    return false;
  }
}

export async function runDataSourceTestJobOnce(requestedJobId?: string) {
  const job = await claimDataSourceTest(requestedJobId);
  if (!job) return false;
  await processDataSourceTest(job);
  return true;
}

export async function testDataSource(
  user: DataflowUser,
  input: { projectId: string; sourceId: string }
) {
  await requireProjectAccess(user, input.projectId, "edit");
  const [sources] = await db().query<mysql.RowDataPacket[]>(
    "SELECT id,projectId,sourceType,status,connectionJson,credentialRef FROM data_source WHERE id=? AND projectId=? LIMIT 1",
    [input.sourceId, input.projectId]
  );
  const source = sources[0];
  if (!source) throw new Error("数据源不存在或不属于当前项目。");
  if(source.status === "disabled") throw new TRPCError({code:"BAD_REQUEST",message:"数据源已停用，请先恢复配置后再测试；连接测试不会启用数据源。"});
  const configHash = sourceConfigHash(
    source.sourceType,
    parseJson(source.connectionJson, {}),
    source.credentialRef
  );
  const testId = id();
  await db().query(
    "INSERT INTO data_source_test_run (id,projectId,sourceId,sourceType,status,configHash,maxAttempts,requestId,triggeredByUserId) VALUES (?,?,?,?, 'queued',?,?,?,?)",
    [
      testId,
      input.projectId,
      input.sourceId,
      source.sourceType,
      configHash,
      2,
      currentRequestId() ?? null,
      user.id,
    ]
  );
  // Try this exact job once for fast feedback; the process worker remains the
  // durable fallback if another worker already claimed it or the probe is slow.
  await runDataSourceTestJobOnce(testId);
  const [runs] = await db().query<mysql.RowDataPacket[]>(
    "SELECT id,status,errorCategory,evidenceJson,errorJson,endpointHost,latencyMs,createdAt,startedAt,finishedAt FROM data_source_test_run WHERE id=? LIMIT 1",
    [testId]
  );
  const run = runs[0];
  return {
    ...run,
    evidence: parseJson(run?.evidenceJson, null),
    error: parseJson(run?.errorJson, null),
    evidenceJson: undefined,
    errorJson: undefined,
  };
}

export async function listDataSourceTests(
  user: DataflowUser,
  input: { projectId: string; sourceId?: string; limit?: number }
) {
  await requireProjectAccess(user, input.projectId, "view");
  const clauses = ["t.projectId=?"];
  const params: unknown[] = [input.projectId];
  if (input.sourceId) {
    clauses.push("t.sourceId=?");
    params.push(input.sourceId);
  }
  params.push(Math.min(Math.max(input.limit ?? 30, 1), 100));
  const [rows] = await db().query<mysql.RowDataPacket[]>(
    `SELECT t.id,t.sourceId,s.name AS sourceName,t.sourceType,t.status,t.errorCategory,t.endpointHost,t.evidenceJson,t.errorJson,t.latencyMs,t.requestId,t.createdAt,t.startedAt,t.finishedAt
       FROM data_source_test_run t JOIN data_source s ON s.id=t.sourceId
      WHERE ${clauses.join(" AND ")} ORDER BY t.createdAt DESC LIMIT ?`,
    params
  );
  return rows.map(row => ({
    ...row,
    evidence: parseJson(row.evidenceJson, null),
    error: parseJson(row.errorJson, null),
    evidenceJson: undefined,
    errorJson: undefined,
  }));
}

export async function deleteDataSource(
  user: DataflowUser,
  projectId: string,
  sourceId: string
) {
  await requireProjectAccess(user, projectId, "edit");
  const [assets] = await db().query<mysql.RowDataPacket[]>(
    "SELECT id FROM data_asset WHERE sourceId=? LIMIT 1",
    [sourceId]
  );
  if (assets[0])
    throw new Error("数据源仍包含已探查资源，请先移除或迁移资源。 ");
  const [result] = await db().query<mysql.ResultSetHeader>(
    "DELETE FROM data_source WHERE id=? AND projectId=?",
    [sourceId, projectId]
  );
  if (!result.affectedRows) throw new Error("数据源不存在或不属于当前项目。 ");
  return true;
}

export async function createDataAsset(
  user: DataflowUser,
  input: {
    projectId: string;
    sourceId?: string | null;
    name: string;
    assetType: "table" | "view" | "file" | "endpoint" | "dataset";
    schema: unknown[];
    sample?: unknown[];
    requestKey?: string;
  }
) {
  const value = {
    sourceId: input.sourceId ?? null,
    name: input.name.trim(),
    assetType: input.assetType,
    schema: input.schema.slice(0, 100),
    sample: normalizeRows(input.sample, 200),
  };
  return createProjectResource(user, {
    projectId: input.projectId,
    kind: "asset",
    requestKey: input.requestKey,
    payload: value,
    create: async (connection, resourceId) => {
      if (value.sourceId) {
        const [sources] = await connection.query<mysql.RowDataPacket[]>(
          "SELECT id FROM data_source WHERE id=? AND projectId=? FOR SHARE",
          [value.sourceId, input.projectId]
        );
        if (!sources[0])
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "关联数据源不存在或不属于当前项目。",
          });
      }
      await connection.query(
        "INSERT INTO data_asset (id,projectId,sourceId,name,assetType,schemaJson,sampleJson,status,createdByUserId) VALUES (?,?,?,?,?,?,?,'active',?)",
        [
          resourceId,
          input.projectId,
          value.sourceId,
          value.name,
          value.assetType,
          JSON.stringify(value.schema),
          JSON.stringify(value.sample),
          user.id,
        ]
      );
    },
  });
}

export async function updateDataAsset(
  user: DataflowUser,
  input: {
    projectId: string;
    assetId: string;
    name?: string;
    schema?: unknown[];
    sample?: unknown[];
    status?: "active" | "disabled";
  }
) {
  await requireProjectAccess(user, input.projectId, "edit");
  const [rows] = await db().query<mysql.RowDataPacket[]>(
    "SELECT * FROM data_asset WHERE id=? AND projectId=? LIMIT 1",
    [input.assetId, input.projectId]
  );
  if (!rows[0]) throw new Error("数据资源不存在或不属于当前项目。 ");
  const current = rows[0];
  await db().query(
    "UPDATE data_asset SET name=?,schemaJson=?,sampleJson=?,status=?,updatedAt=NOW() WHERE id=? AND projectId=?",
    [
      input.name?.trim() || current.name,
      JSON.stringify(input.schema ?? parseJson(current.schemaJson, [])),
      JSON.stringify(
        input.sample === undefined
          ? normalizeRows(parseJson(current.sampleJson, []), 200)
          : normalizeRows(input.sample, 200)
      ),
      input.status ?? current.status,
      input.assetId,
      input.projectId,
    ]
  );
  return true;
}

export async function deleteDataAsset(
  user: DataflowUser,
  projectId: string,
  assetId: string
) {
  await requireProjectAccess(user, projectId, "edit");
  const [result] = await db().query<mysql.ResultSetHeader>(
    "DELETE FROM data_asset WHERE id=? AND projectId=? AND NOT EXISTS (SELECT 1 FROM data_connector_version WHERE assetId=? AND projectId=?)",
    [assetId, projectId, assetId, projectId]
  );
  if (!result.affectedRows) {
    const [versions] = await db().query<mysql.RowDataPacket[]>("SELECT id FROM data_connector_version WHERE assetId=? AND projectId=? LIMIT 1", [assetId, projectId]);
    if (versions.length) throw new TRPCError({ code: "CONFLICT", message: "数据资源含固定版本，请停用资源以保留历史实例与回执。" });
    throw new Error("数据资源不存在或不属于当前项目。 ");
  }
  return true;
}

export async function createDataUdf(
  user: DataflowUser,
  input: {
    projectId: string;
    name: string;
    udfType: "sql" | "javascript" | "python" | "jar";
    description?: string;
    params?: unknown[];
    returnType?: string;
    artifactRef?: string;
    requestKey?: string;
  }
) {
  const value = {
    name: input.name.trim(),
    udfType: input.udfType,
    description: input.description?.trim() || null,
    params: input.params ?? [],
    returnType: input.returnType?.trim() || null,
    artifactRef: input.artifactRef?.trim() || null,
  };
  return createProjectResource(user, {
    projectId: input.projectId,
    kind: "udf",
    requestKey: input.requestKey,
    payload: value,
    create: async (connection, resourceId) => {
      await connection.query(
        "INSERT INTO data_udf (id,projectId,name,udfType,description,paramsJson,returnType,artifactRef,status,createdByUserId) VALUES (?,?,?,?,?,?,?,?, 'draft',?)",
        [
          resourceId,
          input.projectId,
          value.name,
          value.udfType,
          value.description,
          JSON.stringify(value.params),
          value.returnType,
          value.artifactRef,
          user.id,
        ]
      );
    },
  });
}

export async function updateDataUdf(
  user: DataflowUser,
  input: {
    projectId: string;
    udfId: string;
    name?: string;
    description?: string | null;
    params?: unknown[];
    returnType?: string | null;
    status?: "draft" | "approved" | "disabled";
  }
) {
  await requireProjectAccess(user, input.projectId, "edit");
  const updates: string[] = ["updatedAt=NOW()"];
  const values: unknown[] = [];
  const patch = (column: string, value: unknown) => {
    updates.push(column + "=?");
    values.push(value);
  };
  if (input.name?.trim()) patch("name", input.name.trim());
  if (input.description !== undefined) patch("description", input.description?.trim() || null);
  if (input.params !== undefined) patch("paramsJson", JSON.stringify(input.params));
  if (input.returnType !== undefined) patch("returnType", input.returnType?.trim() || null);
  if (input.status !== undefined) patch("status", input.status);
  const [result] = await db().query<mysql.ResultSetHeader>(
    "UPDATE data_udf SET " + updates.join(",") + " WHERE id=? AND projectId=?",
    [...values, input.udfId, input.projectId]
  );
  if (!result.affectedRows) throw new Error("UDF 不存在或不属于当前项目。");
  return true;
}

export async function deleteDataUdf(
  user: DataflowUser,
  projectId: string,
  udfId: string
) {
  await requireProjectAccess(user, projectId, "edit");
  const [result] = await db().query<mysql.ResultSetHeader>(
    "DELETE FROM data_udf WHERE id=? AND projectId=?",
    [udfId, projectId]
  );
  if (!result.affectedRows) throw new Error("UDF 不存在或不属于当前项目。 ");
  return true;
}

export async function createDataTag(
  user: DataflowUser,
  input: {
    projectId: string;
    name: string;
    color?: string;
    requestKey?: string;
  }
) {
  const value = { name: input.name.trim(), color: input.color ?? "#2d6bea" };
  return createProjectResource(user, {
    projectId: input.projectId,
    kind: "tag",
    requestKey: input.requestKey,
    payload: value,
    create: async (connection, resourceId) => {
      await connection.query(
        "INSERT INTO data_tag (id,projectId,name,color,createdByUserId) VALUES (?,?,?,?,?)",
        [resourceId, input.projectId, value.name, value.color, user.id]
      );
    },
  });
}

export async function deleteDataTag(
  user: DataflowUser,
  projectId: string,
  tagId: string
) {
  await requireProjectAccess(user, projectId, "edit");
  const [result] = await db().query<mysql.ResultSetHeader>(
    "DELETE FROM data_tag WHERE id=? AND projectId=?",
    [tagId, projectId]
  );
  if (!result.affectedRows) throw new Error("标签不存在或不属于当前项目。 ");
  return true;
}

export async function createProjectPlugin(
  user: DataflowUser,
  input: {
    projectId: string;
    name: string;
    pluginType: "transform" | "connector" | "visualization";
    version: string;
    config?: JsonRecord;
    requestKey?: string;
  }
) {
  assertNoInlineSecret(input.config);
  const value = {
    name: input.name.trim(),
    pluginType: input.pluginType,
    version: input.version.trim(),
    config: input.config ?? {},
  };
  return createProjectResource(user, {
    projectId: input.projectId,
    kind: "plugin",
    requestKey: input.requestKey,
    payload: value,
    create: async (connection, resourceId) => {
      await connection.query(
        "INSERT INTO project_plugin (id,projectId,name,pluginType,version,configJson,status,createdByUserId) VALUES (?,?,?,?,?,?,'enabled',?)",
        [
          resourceId,
          input.projectId,
          value.name,
          value.pluginType,
          value.version,
          JSON.stringify(value.config),
          user.id,
        ]
      );
    },
  });
}

export async function updateProjectPlugin(
  user: DataflowUser,
  input: {
    projectId: string;
    pluginId: string;
    status?: "enabled" | "disabled";
    version?: string;
    config?: JsonRecord;
  }
) {
  await requireProjectAccess(user, input.projectId, "edit");
  if (input.config) assertNoInlineSecret(input.config);
  const [rows] = await db().query<mysql.RowDataPacket[]>(
    "SELECT * FROM project_plugin WHERE id=? AND projectId=? LIMIT 1",
    [input.pluginId, input.projectId]
  );
  if (!rows[0]) throw new Error("插件不存在或不属于当前项目。 ");
  const current = rows[0];
  await db().query(
    "UPDATE project_plugin SET status=?,version=?,configJson=?,updatedAt=NOW() WHERE id=? AND projectId=?",
    [
      input.status ?? current.status,
      input.version?.trim() || current.version,
      JSON.stringify(input.config ?? parseJson(current.configJson, {})),
      input.pluginId,
      input.projectId,
    ]
  );
  return true;
}

export async function deleteProjectPlugin(
  user: DataflowUser,
  projectId: string,
  pluginId: string
) {
  await requireProjectAccess(user, projectId, "edit");
  const [result] = await db().query<mysql.ResultSetHeader>(
    "DELETE FROM project_plugin WHERE id=? AND projectId=?",
    [pluginId, projectId]
  );
  if (!result.affectedRows) throw new Error("插件不存在或不属于当前项目。 ");
  return true;
}

export async function listDataflows(user: DataflowUser, projectId: string) {
  await requireProjectAccess(user, projectId, "view");
  const [rows] = await db().query<mysql.RowDataPacket[]>(
    "SELECT w.*, (SELECT COUNT(*) FROM dataflow_run r WHERE r.workflowId=w.id) AS dataflowRunCount, (SELECT status FROM dataflow_schedule s WHERE s.workflowId=w.id LIMIT 1) AS scheduleStatus FROM workflow w WHERE w.projectId=? AND w.flowType='data' ORDER BY w.updatedAt DESC",
    [projectId]
  );
  return rows.map(row => ({
    ...row,
    definition: parseJson(row.definitionJson, { nodes: [], edges: [] }),
    definitionJson: undefined,
  }));
}

type ManualRunScope = { projectId: string; workflowId: string; mode?: "formal" | "test"; idempotencyKey: string; scenario?: { requestId: string } };
function manualReceiptId(userId: number, scope: ManualRunScope) {
  const identity = [userId, scope.projectId, scope.workflowId, scope.mode ?? "formal", scope.idempotencyKey];
  return createHash("sha256").update(JSON.stringify(scope.scenario ? ["workflow_scenario", ...identity] : identity)).digest("hex");
}
export async function dataflowRunReceipt(user: DataflowUser, input: ManualRunScope) {
  await requireProjectAccess(user, input.projectId, input.mode === "test" ? "edit" : "run");
  const scenarioPredicate = input.scenario ? " AND r.executionSource=? AND r.requestId=?" : "";
  const [rows] = await db().query<mysql.RowDataPacket[]>(
    `SELECT r.id,r.status FROM dataflow_manual_receipt m JOIN dataflow_run r ON r.id=m.runId
     WHERE m.id=? AND r.projectId=? AND r.workflowId=? AND r.triggeredByUserId=?${scenarioPredicate}`,
    [manualReceiptId(user.id, input), input.projectId, input.workflowId, user.id,
      ...(input.scenario ? [scenarioDataflowSource, input.scenario.requestId] : [])]
  );
  return rows[0] ? { runId: String(rows[0].id), status: String(rows[0].status) } : null;
}
export async function runDataflow(
  user: DataflowUser,
  input: {
    projectId: string;
    workflowId: string;
    data?: JsonRecord;
    idempotencyKey?: string;
    triggerType?: "manual" | "schedule";
    mode?: "formal" | "test";
    scheduleBucket?: string;
    scheduleAdmission?: NativeScheduleAdmission;
    hostedTaskUid?: string;
    expectedDefinitionVersion?: number;
    expectedExecutionPlanHash?: string;
    scenario?: { requestId: string };
  }
) {
  if (input.scenario && (input.mode !== "test" || input.triggerType === "schedule"))
    throw new TRPCError({ code: "BAD_REQUEST", message: "场景试跑仅支持手动测试。" });
  const accessMode =
    input.triggerType === "schedule" || input.mode === "test" ? "edit" : "run";
  const admissionPermission = accessMode === "edit"
    ? "project:workflow:edit" : "project:workflow:run";
  await requireProjectAccess(user, input.projectId, accessMode);
  const runId = id();
  let definition: any;
  let executionPlan: WorkflowExecutionPlan;
  let executionPlanHash: string;
  const connection = await db().getConnection();
  try {
    await connection.beginTransaction();
    // 等待事务锁后重新核对账号、会话及授权，与其他业务写操作使用相同锁顺序。
    const [actors] = await connection.query<mysql.RowDataPacket[]>(
      "SELECT id,role,status,tokenVersion FROM users WHERE id=? FOR SHARE",
      [user.id]
    );
    const actor = actors[0];
    if (
      !actor ||
      actor.status !== "active" ||
      (user.tokenVersion !== undefined &&
        Number(actor.tokenVersion) !== user.tokenVersion)
    )
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "登录状态已变化，请刷新权限后重新发起。",
      });
    await lockActiveProject(connection, input.projectId, "share");
    const access = await getProjectAccess(
      { id: Number(actor.id), role: actor.role === "admin" ? "admin" : "user" },
      input.projectId,
      { connection, lock: "shared" }
    );
    if (
      !access.exists ||
      !access.permissions.has(admissionPermission)
    )
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "业务权限已变化，当前账号不能发起此数据流程。",
      });
    const [workflows] = await connection.query<mysql.RowDataPacket[]>(
      "SELECT * FROM workflow WHERE id=? AND projectId=? AND flowType='data' AND archivedAt IS NULL LIMIT 1 FOR SHARE",
      [input.workflowId, input.projectId]
    );
    const workflow = workflows[0];
    if (!workflow) throw new Error("数据流不存在、已归档或不属于当前项目。 ");
    if (input.idempotencyKey && input.triggerType !== "schedule") {
      const receiptId = manualReceiptId(user.id, { ...input, idempotencyKey: input.idempotencyKey });
      const hash = createHash("sha256").update(canonicalResourcePayload({
        data: input.data ?? {}, version: input.expectedDefinitionVersion ?? null, plan: input.expectedExecutionPlanHash ?? null,
      })).digest("hex");
      await connection.query(
        "INSERT INTO dataflow_manual_receipt (id,payloadHash,runId) VALUES (?,?,?) ON DUPLICATE KEY UPDATE id=dataflow_manual_receipt.id",
        [receiptId,hash,runId]
      );
      const [receipts] = await connection.query<mysql.RowDataPacket[]>(
        "SELECT payloadHash,runId FROM dataflow_manual_receipt WHERE id=? FOR UPDATE", [receiptId]
      );
      const receipt = receipts[0];
      if (receipt.payloadHash !== hash) throw new TRPCError({ code: "CONFLICT", message: "同一操作的输入或所读版本已变化，请核对原运行。" });
      if (receipt.runId !== runId) {
        const [original] = await connection.query<mysql.RowDataPacket[]>("SELECT status FROM dataflow_run WHERE id=? FOR SHARE", [receipt.runId]);
        if (!original[0]) throw new TRPCError({ code: "CONFLICT", message: "原运行记录已移除，请重新发起。" });
        await connection.commit();
        return { runId: String(receipt.runId), status: String(original[0].status), output: null };
      }
    }
    if (input.scenario) {
      assertWorkflowScenarioDraft(input.projectId, {
        projectId: workflow.projectId, status: workflow.status, archivedAt: workflow.archivedAt,
      });
      const workflowAccess = await getWorkflowAccess(
        { id: Number(actor.id), role: actor.role === "admin" ? "admin" : "user" },
        input.workflowId,
        { connection, lock: true }
      );
      if (!workflowAccess.permissions.has("workflow:edit"))
        throw new TRPCError({ code: "FORBIDDEN", message: "当前账号需要流程编辑权限。" });
      assertScenarioSampleRows(input.data?.rows);
    }
    if (input.triggerType === "schedule" && workflow.status !== "published")
      throw new Error("定时调度的流程必须处于已发布状态。 ");
    if (input.mode !== "test" && workflow.status !== "published")
      throw new Error(
        "数据流程尚未发布，无法正式运行；请先发布，或由编辑者使用草稿测试。"
      );
    const publishedPlan = parseJson(workflow.publishedExecutionPlanJson, null);
    const executionSource = resolveWorkflowExecutionSource({
      workflowStatus: String(workflow.status),
      publishedPlan,
      publishedPlanHash: workflow.publishedExecutionPlanHash
        ? String(workflow.publishedExecutionPlanHash)
        : null,
    });
    if (executionSource === "published_plan") {
      executionPlan = assertWorkflowExecutionPlan(
        publishedPlan,
        String(workflow.publishedExecutionPlanHash),
        "data"
      );
      executionPlanHash = String(workflow.publishedExecutionPlanHash);
    } else {
      const compiled = compileDataflowExecutionPlan(
        parseJson(workflow.definitionJson, { nodes: [], edges: [] })
      );
      executionPlan = compiled.plan;
      executionPlanHash = compiled.planHash;
    }
    assertRunPreflightRevision(Number(workflow.definitionVersion), executionPlanHash, input);
    definition = executionPlan.definition;
    if (input.scenario) {
      assertWorkflowScenarioDefinitionSafe(executionPlan.definition, "data");
      const ids = Array.from(new Set(executionPlan.definition.nodes.map(scenarioSourceAssetId).filter(Boolean)));
      if (ids.length) {
        const [assets] = await connection.query<mysql.RowDataPacket[]>(
          `SELECT a.id FROM data_asset a
           LEFT JOIN data_source s ON s.id=a.sourceId AND s.projectId=a.projectId
           WHERE a.projectId=? AND a.id IN (?) AND a.status='active'
             AND (a.sourceId IS NULL OR (s.sourceType='inline' AND s.status<>'disabled'))`,
          [input.projectId, ids]
        );
        const usable = new Set(assets.map(asset => String(asset.id)));
        const incompatible = executionPlan.definition.nodes.find(node => {
          const assetId = scenarioSourceAssetId(node);
          return assetId && !usable.has(assetId);
        });
        if (incompatible)
          throw new TRPCError({ code: "BAD_REQUEST", message: `节点「${incompatible.name || incompatible.id}」只可使用测试项目的内联数据资源。` });
      }
    }
    await assertDataflowResourcesReady(connection,input.projectId,definition,true);
    const admission = input.scheduleAdmission
      ? await lockNativeScheduleAdmission(
          connection,
          input,
          input.scheduleAdmission,
          user.id
        )
      : null;
    if (input.hostedTaskUid) {
      const [hosted] = await connection.query<mysql.RowDataPacket[]>(
        "SELECT id FROM dataflow_schedule WHERE projectId=? AND workflowId=? AND schedulerType='hosted' AND status='active' AND scheduleCronTaskUid=? FOR UPDATE",
        [input.projectId, input.workflowId, input.hostedTaskUid]
      );
      if (!hosted[0]) throw new ScheduleSupersededError();
    }
    const requestId = input.scenario?.requestId ?? currentRequestId() ?? null;
    await connection.query(
      "INSERT INTO dataflow_run (id,projectId,workflowId,triggerType,scheduleBucket,status,definitionSnapshotJson,executionPlanJson,executionPlanHash,executionSource,definitionVersion,requestId,inputJson,triggeredByUserId,admissionPermission) VALUES (?,?,?,?,?, 'queued',?,?,?,?,?,?,?,?,?)",
      [
        runId,
        input.projectId,
        input.workflowId,
        input.triggerType ?? "manual",
        admission?.bucket ?? input.scheduleBucket ?? null,
        JSON.stringify(definition),
        JSON.stringify(executionPlan),
        executionPlanHash,
        input.scenario ? scenarioDataflowSource : executionSource,
        Number(workflow.definitionVersion),
        requestId,
        JSON.stringify(input.data ?? {}),
        user.id,
        admissionPermission,
      ]
    );
    await connection.query(
      "INSERT INTO dataflow_run_job (id,runId,status,maxAttempts,requestId) VALUES (?,?,'queued',3,?)",
      [id(), runId, requestId]
    );
    if (admission)
      await advanceNativeDataflowSchedule(
        connection,
        admission.schedule,
        runId
      );
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
  // Admission is durable at commit. The process worker owns execution; HTTP
  // must not wait for node I/O or launch an untracked background promise.
  return {
    runId,
    status: "queued" as
      | "queued"
      | "running"
      | "success",
    output: null,
  };
}

/** Only internal plans are discovered; legacy hosted rows require explicit operator changes. */
export async function queueDueNativeDataflowsOnce() {
  const [due] = await db().query<mysql.RowDataPacket[]>(
    "SELECT s.id,s.projectId,s.workflowId,s.revision,DATE_FORMAT(s.nextRunAt,'%Y-%m-%dT%H:%i:%sZ') AS dueAt,p.ownerUserId,u.role AS ownerRole FROM dataflow_schedule s JOIN flow_project p ON p.id=s.projectId JOIN users u ON u.id=p.ownerUserId WHERE s.schedulerType='internal' AND s.status='active' AND s.nextRunAt<=UTC_TIMESTAMP() ORDER BY s.nextRunAt,s.id LIMIT 10"
  );
  let queued = 0;
  for (const schedule of due) {
    try {
      await runDataflow(
        {
          id: Number(schedule.ownerUserId),
          role: schedule.ownerRole === "admin" ? "admin" : "user",
        },
        {
          projectId: String(schedule.projectId),
          workflowId: String(schedule.workflowId),
          triggerType: "schedule",
          scheduleAdmission: {
            id: String(schedule.id),
            revision: Number(schedule.revision),
            dueAt: String(schedule.dueAt),
          },
        }
      );
      queued++;
    } catch (error) {
      if (error instanceof ScheduleSupersededError) continue;
      if (isTransientScheduleError(error)) {
        console.warn("[DataflowSchedule] Admission deferred", {
          scheduleId: schedule.id,
        });
        continue;
      }
      await db().query(
        "UPDATE dataflow_schedule SET status='paused',revision=revision+1,nextRunAt=NULL,lastError=?,updatedAt=NOW() WHERE id=? AND revision=? AND status='active' AND nextRunAt=? AND EXISTS (SELECT 1 FROM flow_project p WHERE p.id=dataflow_schedule.projectId AND p.ownerUserId=?)",
        [
          "未能发起定时运行，请检查流程发布状态和业务权限后重新启用。",
          schedule.id,
          schedule.revision,
          String(schedule.dueAt).slice(0, 19).replace("T", " "),
          schedule.ownerUserId,
        ]
      );
      console.warn("[DataflowSchedule] Admission failed", {
        scheduleId: schedule.id,
        message: error instanceof Error ? error.message : "unknown",
      });
    }
  }
  return queued;
}

export async function listDataflowRuns(
  user: DataflowUser,
  input: {
    projectId: string;
    workflowId?: string;
    limit?: number;
    summaryOnly?: boolean;
  }
) {
  await requireProjectAccess(user, input.projectId, "view");
  const clauses = ["r.projectId=?"];
  const params: unknown[] = [input.projectId];
  if (input.workflowId) {
    clauses.push("r.workflowId=?");
    params.push(input.workflowId);
  }
  params.push(Math.min(Math.max(input.limit ?? 60, 1), 200));
  const projection = input.summaryOnly
    ? "r.id,r.projectId,r.workflowId,r.status,r.triggerType,r.triggeredByUserId,r.durationMs,r.startedAt,r.finishedAt,r.createdAt,r.executionSource,r.admissionPermission,r.definitionVersion"
    : "r.*";
  const [rows] = await db().query<mysql.RowDataPacket[]>(
    `SELECT ${projection},w.name AS workflowName,u.name AS triggerName FROM dataflow_run r JOIN workflow w ON w.id=r.workflowId LEFT JOIN users u ON u.id=r.triggeredByUserId WHERE ${clauses.join(" AND ")} ORDER BY r.createdAt DESC LIMIT ?`,
    params
  );
  if (input.summaryOnly)
    return rows.map(row => ({ ...row, status: String(row.status) }));
  return rows.map(row => ({
    ...row,
    input: parseJson(row.inputJson, {}),
    status: String(row.status),
    output: parseJson(row.outputJson, null),
    error: parseJson(row.errorJson, null),
    checkpoint: parseJson(row.checkpointJson, null),
    watermarkInput: parseJson(row.watermarkInputJson, null),
    watermarkOutput: parseJson(row.watermarkOutputJson, null),
    inputJson: undefined,
    outputJson: undefined,
    errorJson: undefined,
    checkpointJson: undefined,
    watermarkInputJson: undefined,
    watermarkOutputJson: undefined,
  }));
}

export async function pageDataflowRuns(
  user: DataflowUser,
  input: {
    projectId: string;
    workflowId?: string;
    limit?: number;
    cursor?: string;
    search?: string;
    status?: "queued" | "running" | "success" | "failed" | "cancelled";
    trigger?: string;
    createdFrom?: Date;
    createdBefore?: Date;
  }
) {
  const access = await requireProjectAccess(user, input.projectId, "view");
  let after;
  try {
    after = decodeWorkbenchPageCursor(input.cursor, "instance");
  } catch {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "运行记录游标无效，请重新查询。",
    });
  }
  if (
    input.createdFrom &&
    input.createdBefore &&
    input.createdFrom >= input.createdBefore
  )
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "开始日期不能晚于结束日期。",
    });
  const clauses = ["r.projectId=?"],
    params: unknown[] = [input.projectId];
  for (const [field, value] of [
    ["workflowId", input.workflowId],
    ["status", input.status],
  ] as const)
    if (value) {
      clauses.push(`r.${field}=?`);
      params.push(value);
    }
  const like = (value: string) => `%${value.trim().replace(/[!%_]/g, "!$&")}%`;
  if (input.search?.trim()) {
    clauses.push("CONCAT_WS(' ',r.id,w.name) LIKE ? ESCAPE '!'");
    params.push(like(input.search));
  }
  if (input.trigger?.trim()) {
    clauses.push(
      "CONCAT_WS(' ',r.triggeredByUserId,u.name,u.username) LIKE ? ESCAPE '!'"
    );
    params.push(like(input.trigger));
  }
  for (const [operator, date] of [
    [">=", input.createdFrom],
    ["<", input.createdBefore],
  ] as const) {
    if (!date) continue;
    const epochSeconds = date.getTime() / 1000;
    // Convert the bound in MySQL's session time zone, with the indexed column unchanged.
    clauses.push(`r.createdAt${operator}COALESCE(FROM_UNIXTIME(?),?)`);
    params.push(epochSeconds, epochSeconds < 0 ? "1000-01-01" : "9999-12-31");
  }
  if (after) {
    clauses.push("(r.createdAt<? OR (r.createdAt=? AND r.id<?))");
    params.push(after.createdAt, after.createdAt, after.id);
  }
  const limit = Math.min(100, Math.max(1, input.limit ?? 10));
  params.push(limit + 1);
  const [rows] = await db().query<mysql.RowDataPacket[]>(
    `SELECT r.id,r.projectId,r.workflowId,r.status,r.triggerType,r.triggeredByUserId,r.durationMs,r.startedAt,r.finishedAt,r.createdAt,r.executionSource,r.admissionPermission,r.definitionVersion,
      DATE_FORMAT(r.createdAt,'%Y-%m-%d %H:%i:%s.%f') AS cursorCreatedAt,w.name AS workflowName,COALESCE(NULLIF(u.name,''),u.username) AS triggerName
     FROM dataflow_run r JOIN workflow w ON w.id=r.workflowId LEFT JOIN users u ON u.id=r.triggeredByUserId
     WHERE ${clauses.join(" AND ")} ORDER BY r.createdAt DESC,r.id DESC LIMIT ?`,
    params
  );
  const last = rows[Math.min(rows.length, limit) - 1];
  return {
    items: rows.slice(0, limit).map(({ cursorCreatedAt, ...row }) => Object.assign(row, { canCancel: canCancelDataflowRun(user.id, access.permissions, row as any) })),
    hasMore: rows.length > limit,
    nextCursor:
      rows.length > limit
        ? encodeWorkbenchPageCursor({
            kind: "instance",
            createdAt: String(last.cursorCreatedAt),
            id: String(last.id),
          })
        : null,
  };
}

export async function getDataflowRun(
  user: DataflowUser,
  input: { projectId: string; runId: string }
) {
  const access = await requireProjectAccess(user, input.projectId, "view");
  const [rows] = await db().query<mysql.RowDataPacket[]>(
    `SELECT r.*, w.name AS workflowName, u.name AS triggerName
       FROM dataflow_run r
       JOIN workflow w ON w.id = r.workflowId
       LEFT JOIN users u ON u.id = r.triggeredByUserId
      WHERE r.projectId = ? AND r.id = ? LIMIT 1`,
    [input.projectId, input.runId]
  );
  const row = rows[0];
  if (!row) return null;
  const r = row as any;
  const [nodeRuns] = await db().query<mysql.RowDataPacket[]>(
    `SELECT id, nodeId, nodeType, status, sequenceNo, attempt, rowCount, durationMs, inputJson, outputJson, errorJson, startedAt, finishedAt
       FROM dataflow_node_run
      WHERE runId = ? ORDER BY sequenceNo ASC, startedAt ASC`,
    [input.runId]
  );
  return {
    id: String(r.id),
    projectId: String(r.projectId),
    workflowId: String(r.workflowId),
    definitionSnapshot: dataflowRunSnapshot(r.definitionSnapshotJson),
    executionSource: r.executionSource ? String(r.executionSource) : null,
    definitionVersion:
      r.definitionVersion === null || r.definitionVersion === undefined
        ? null
        : Number(r.definitionVersion),
    status: String(r.status),
    canCancel: canCancelDataflowRun(user.id, access.permissions, r),
    cancellation: parseJson(r.cancellationJson, null) as { actorUserId: number; actorLabel: string; cancelledAt: string; reason: string } | null,
    durationMs: r.durationMs as number | null,
    startedAt: r.startedAt as Date | null,
    finishedAt: r.finishedAt as Date | null,
    workflowName: String(r.workflowName || ""),
    triggerName: r.triggerName ? String(r.triggerName) : null,
    input: parseJson(r.inputJson, {}),
    output: parseJson(r.outputJson, null),
    error: parseJson(r.errorJson, null),
    checkpoint: parseJson(r.checkpointJson, null),
    watermarkInput: parseJson(r.watermarkInputJson, null),
    watermarkOutput: parseJson(r.watermarkOutputJson, null),
    nodeRuns: nodeRuns.map((n: any) => ({
      id: String(n.id),
      nodeId: String(n.nodeId),
      nodeType: String(n.nodeType),
      status: String(n.status),
      sequenceNo: Number(n.sequenceNo),
      attempt: Number(n.attempt),
      rowCount: n.rowCount as number | null,
      durationMs: n.durationMs as number | null,
      startedAt: n.startedAt as Date | null,
      finishedAt: n.finishedAt as Date | null,
      input: parseJson(n.inputJson, {}),
      output: parseJson(n.outputJson, null),
      error: parseJson(n.errorJson, null),
    })),
  };
}

export async function getDataflowArtifactRows(user: DataflowUser, input: {
  projectId: string; runId: string; artifactId: string; offset: number; limit: number;
}) {
  await requireProjectAccess(user, input.projectId, "view");
  const [items] = await db().execute<mysql.RowDataPacket[]>(
    `SELECT a.id,a.format,a.rowCount,a.partitionJson,a.dataJson FROM dataflow_dataset_artifact a
       JOIN dataflow_run r ON r.id=a.runId WHERE r.projectId=? AND r.id=? AND a.id=?`,
    [input.projectId, input.runId, input.artifactId]
  );
  const artifact = items[0];
  if (!artifact) throw new TRPCError({ code: "NOT_FOUND", message: "运行数据产物不存在。" });
  const total = Number(artifact.rowCount);
  const rows = artifact.format === "ndjson"
    ? await readDataflowRows(artifact.id, parseJson(artifact.partitionJson, null) as ArtifactIndex, total, input.offset, input.limit)
    : normalizeRows((parseJson(artifact.dataJson, {}) as JsonRecord).rows).slice(input.offset, input.offset + input.limit);
  return { rows, total };
}

export async function getDataflowRunLineage(
  user: DataflowUser,
  input: { projectId: string; runId: string }
) {
  await requireProjectAccess(user, input.projectId, "view");
  const [runs] = await db().query<mysql.RowDataPacket[]>(
    "SELECT id,status,checkpointJson,watermarkInputJson,watermarkOutputJson FROM dataflow_run WHERE id=? AND projectId=? LIMIT 1",
    [input.runId, input.projectId]
  );
  if (!runs[0]) throw new Error("数据流运行不存在或不属于当前项目。");
  const [artifacts, lineage] = await Promise.all([
    db().query<mysql.RowDataPacket[]>(
      `SELECT a.id,a.nodeId,a.nodeRunId,a.schemaJson,a.schemaHash,a.storageRef,a.format,a.partitionJson,a.rowCount,a.byteCount,a.watermarkJson,a.sampleJson,a.expiresAt,a.createdAt,n.sequenceNo,n.nodeType,n.attempt
         FROM dataflow_dataset_artifact a JOIN dataflow_node_run n ON n.id=a.nodeRunId
        WHERE a.runId=? ORDER BY n.sequenceNo`,
      [input.runId]
    ),
    db().query<mysql.RowDataPacket[]>(
      `SELECT l.id,l.sourceArtifactId,l.targetArtifactId,l.nodeRunId,l.columnMappingJson,l.createdAt,
              source.nodeId AS sourceNodeId,target.nodeId AS targetNodeId
         FROM dataflow_lineage_edge l
         JOIN dataflow_dataset_artifact source ON source.id=l.sourceArtifactId
         JOIN dataflow_dataset_artifact target ON target.id=l.targetArtifactId
        WHERE l.runId=? ORDER BY l.createdAt,l.id`,
      [input.runId]
    ),
  ]);
  const run = runs[0];
  return {
    run: {
      id: run.id,
      status: run.status,
      checkpoint: parseJson(run.checkpointJson, null),
      watermarkInput: parseJson(run.watermarkInputJson, null),
      watermarkOutput: parseJson(run.watermarkOutputJson, null),
    },
    artifacts: artifacts[0].map(row => ({
      ...row,
      schema: parseJson(row.schemaJson, []),
      partition: parseJson(row.partitionJson, null),
      watermark: parseJson(row.watermarkJson, null),
      sample: parseJson(row.sampleJson, []),
      schemaJson: undefined,
      partitionJson: undefined,
      watermarkJson: undefined,
      sampleJson: undefined,
    })),
    lineage: lineage[0].map(row => ({
      ...row,
      columnMapping: parseJson(row.columnMappingJson, null),
      columnMappingJson: undefined,
    })),
  };
}

function validateScheduleCron(cronExpression: string) {
  return validateDataflowScheduleCron(cronExpression);
}

async function getPublishedDataflow(projectId: string, workflowId: string) {
  const [workflows] = await db().query<mysql.RowDataPacket[]>(
    "SELECT id,name FROM workflow WHERE id=? AND projectId=? AND flowType='data' AND status='published' AND archivedAt IS NULL LIMIT 1",
    [workflowId, projectId]
  );
  if (!workflows[0]) throw new Error("数据流不存在、未发布或不属于当前项目。 ");
  return workflows[0];
}

export async function listDataflowSchedules(
  user: DataflowUser,
  projectId: string
) {
  await requireProjectAccess(user, projectId, "view");
  const [rows] = await db().query<mysql.RowDataPacket[]>(
    "SELECT s.*,DATE_FORMAT(s.nextRunAt,'%Y-%m-%dT%H:%i:%sZ') AS nextRunAt,w.name AS workflowName,u.name AS creatorName FROM dataflow_schedule s JOIN workflow w ON w.id=s.workflowId LEFT JOIN users u ON u.id=s.createdByUserId WHERE s.projectId=? AND s.status<>'deleted' ORDER BY s.updatedAt DESC",
    [projectId]
  );
  return rows.map(row => ({
    ...row,
    taskConfigured:
      row.schedulerType === "internal" || Boolean(row.scheduleCronTaskUid),
    revision: Number(row.revision ?? 0),
    activationAvailable:
      row.schedulerType === "internal"
        ? process.env.WORKFLOW_WORKER_ENABLED !== "false"
        : Boolean(
            process.env.BUILT_IN_FORGE_API_URL &&
              process.env.BUILT_IN_FORGE_API_KEY
          ),
    status: String(row.status),
    scheduleCronTaskUid: undefined,
  }));
}

/** Save a paused draft before deployment. It cannot create a hosted job until the callback exists on a published site. */
export async function saveDataflowScheduleDraft(
  user: DataflowUser,
  input: {
    projectId: string;
    workflowId: string;
    cronExpression: string;
    expectedRevision?: number;
  }
) {
  await requireProjectAccess(user, input.projectId, "edit");
  await getPublishedDataflow(input.projectId, input.workflowId);
  const cronExpression = validateScheduleCron(input.cronExpression);
  const [existing] = await db().query<mysql.RowDataPacket[]>(
    "SELECT * FROM dataflow_schedule WHERE workflowId=? LIMIT 1",
    [input.workflowId]
  );
  const scheduleId = existing[0]?.id ?? id();
  if (
    !existing[0] ||
    existing[0].schedulerType === "internal" ||
    existing[0].status === "deleted" ||
    !existing[0].scheduleCronTaskUid
  )
    return saveNativeDataflowSchedule(user.id, input);
  if (existing[0]?.scheduleCronTaskUid) {
    await db().query(
      "UPDATE dataflow_schedule SET cronExpression=?,status='paused',updatedAt=NOW() WHERE id=?",
      [cronExpression, scheduleId]
    );
  } else {
    await db().query(
      `INSERT INTO dataflow_schedule (id,projectId,workflowId,cronExpression,status,createdByUserId)
       VALUES (?,?,?,?, 'paused',?) ON DUPLICATE KEY UPDATE cronExpression=VALUES(cronExpression),status='paused',updatedAt=NOW()`,
      [scheduleId, input.projectId, input.workflowId, cronExpression, user.id]
    );
  }
  await recordScheduleAudit({
    actorUserId: user.id,
    resourceId: scheduleId,
    projectId: input.projectId,
    workflowId: input.workflowId,
    cronExpression,
  });
  return { id: scheduleId, status: "paused" as const, cronExpression };
}

/** Call only after the current checkpoint is published; hosted service will POST by trusted task UID. */
export async function activateDataflowSchedule(
  user: DataflowUser,
  input: { projectId: string; workflowId: string; expectedRevision?: number }
) {
  await requireProjectAccess(user, input.projectId, "edit");
  const [rows] = await db().query<mysql.RowDataPacket[]>(
    "SELECT * FROM dataflow_schedule WHERE projectId=? AND workflowId=? AND status<>'deleted' LIMIT 1",
    [input.projectId, input.workflowId]
  );
  const schedule = rows[0];
  if (!schedule) throw new Error("请先保存数据流调度草稿。 ");
  if (schedule.schedulerType === "internal")
    return changeNativeDataflowSchedule(user.id, input, "activate");
  const flow = await getPublishedDataflow(input.projectId, input.workflowId);
  const callbackPath = "/api/scheduled/dataflow";
  const description = `数据流调度：${flow.name}（${input.workflowId.slice(0, 8)}）`;
  let taskUid = schedule.scheduleCronTaskUid
    ? String(schedule.scheduleCronTaskUid)
    : "";
  let connection: mysql.PoolConnection | undefined;
  try {
    if (schedule.scheduleCronTaskUid) {
      await updateHeartbeatJob(
        String(schedule.scheduleCronTaskUid),
        {
          cron: schedule.cronExpression,
          path: callbackPath,
          method: "POST",
          description,
          enable: true,
        },
        ""
      );
    } else {
      const job = await createHeartbeatJob(
        {
          name: `dataflow-${schedule.id}`,
          cron: schedule.cronExpression,
          path: callbackPath,
          method: "POST",
          description,
        },
        ""
      );
      taskUid = job.taskUid;
      await db().query(
        "UPDATE dataflow_schedule SET scheduleCronTaskUid=? WHERE id=?",
        [job.taskUid, schedule.id]
      );
    }
    connection = await db().getConnection();
    await connection.beginTransaction();
    await lockActiveProject(connection, input.projectId);
    const [workflows] = await connection.query<mysql.RowDataPacket[]>(
      "SELECT id FROM workflow WHERE id=? AND projectId=? AND archivedAt IS NULL AND status='published' FOR UPDATE",
      [input.workflowId, input.projectId]
    );
    if (!workflows[0])
      throw new Error("流程已归档或取消发布，调度未激活。请刷新后重新确认。");
    const [currentSchedules] = await connection.query<mysql.RowDataPacket[]>(
      "SELECT status,scheduleCronTaskUid,cronExpression FROM dataflow_schedule WHERE id=? AND projectId=? AND workflowId=? FOR UPDATE",
      [schedule.id, input.projectId, input.workflowId]
    );
    if (
      !currentSchedules[0] ||
      currentSchedules[0].status === "deleted" ||
      currentSchedules[0].scheduleCronTaskUid !== taskUid ||
      currentSchedules[0].cronExpression !== schedule.cronExpression
    )
      throw new Error("调度配置已变化，未激活本次计划，请刷新后重新确认。");
    await connection.query(
      "UPDATE dataflow_schedule SET status='active',updatedAt=NOW() WHERE id=? AND scheduleCronTaskUid=?",
      [schedule.id, taskUid]
    );
    await connection.commit();
  } catch (error) {
    if (connection) await connection.rollback();
    if (taskUid) {
      try {
        await updateHeartbeatJob(taskUid, { enable: false }, "");
      } catch {
        throw new Error(
          "调度未生效，且远端计划的停用尚未确认，请管理员检查调度服务。"
        );
      }
    }
    throw error;
  } finally {
    connection?.release();
  }
  return { id: schedule.id, status: "active" as const };
}

export async function pauseDataflowSchedule(
  user: DataflowUser,
  input: { projectId: string; workflowId: string; expectedRevision?: number }
) {
  await requireProjectAccess(user, input.projectId, "edit");
  const [rows] = await db().query<mysql.RowDataPacket[]>(
    "SELECT * FROM dataflow_schedule WHERE projectId=? AND workflowId=? AND status<>'deleted' LIMIT 1",
    [input.projectId, input.workflowId]
  );
  const schedule = rows[0];
  if (!schedule) throw new Error("数据流调度不存在。 ");
  if (schedule.schedulerType === "internal")
    return changeNativeDataflowSchedule(user.id, input, "pause");
  if (schedule.scheduleCronTaskUid)
    await updateHeartbeatJob(
      String(schedule.scheduleCronTaskUid),
      { enable: false },
      ""
    );
  await db().query(
    "UPDATE dataflow_schedule SET status='paused',updatedAt=NOW() WHERE id=?",
    [schedule.id]
  );
  return { id: schedule.id, status: "paused" as const };
}

export async function deleteDataflowSchedule(
  user: DataflowUser,
  input: { projectId: string; workflowId: string; expectedRevision?: number }
) {
  await requireProjectAccess(user, input.projectId, "edit");
  const [rows] = await db().query<mysql.RowDataPacket[]>(
    "SELECT * FROM dataflow_schedule WHERE projectId=? AND workflowId=? AND status<>'deleted' LIMIT 1",
    [input.projectId, input.workflowId]
  );
  const schedule = rows[0];
  if (!schedule) throw new Error("数据流调度不存在。 ");
  if (schedule.schedulerType === "internal") {
    await changeNativeDataflowSchedule(user.id, input, "delete");
    return true;
  }
  if (schedule.scheduleCronTaskUid)
    await deleteHeartbeatJob(String(schedule.scheduleCronTaskUid), "");
  await db().query(
    "UPDATE dataflow_schedule SET status='deleted',updatedAt=NOW() WHERE id=?",
    [schedule.id]
  );
  return true;
}

/** Mounted before the static/Vite fallthrough. Never trust body fields: the platform task UID selects the schedule. */
export async function handleDataflowScheduleCallback(
  req: Request,
  res: Response
) {
  try {
    let cronUser;
    try {
      cronUser = await sdk.authenticateRequest(req);
    } catch {
      return res.status(403).json({ error: "cron-only" });
    }
    if (!cronUser.isCron || !cronUser.taskUid)
      return res.status(403).json({ error: "cron-only" });
    const [rows] = await db().query<mysql.RowDataPacket[]>(
      `SELECT s.*,p.ownerUserId,u.role AS ownerRole
         FROM dataflow_schedule s JOIN flow_project p ON p.id=s.projectId JOIN users u ON u.id=p.ownerUserId
        WHERE s.scheduleCronTaskUid=? AND s.schedulerType='hosted' AND s.status='active' LIMIT 1`,
      [cronUser.taskUid]
    );
    const schedule = rows[0];
    if (!schedule) return res.json({ ok: true, skipped: "orphan_or_paused" });
    const scheduleBucket = `${cronUser.taskUid}:${new Date().toISOString().slice(0, 16)}`;
    const [existingRuns] = await db().query<mysql.RowDataPacket[]>(
      "SELECT id,status FROM dataflow_run WHERE workflowId=? AND scheduleBucket=? LIMIT 1",
      [schedule.workflowId, scheduleBucket]
    );
    if (existingRuns[0])
      return res.json({
        ok: true,
        duplicate: true,
        runId: existingRuns[0].id,
        status: existingRuns[0].status,
      });
    let result;
    try {
      result = await runDataflow(
        {
          id: Number(schedule.ownerUserId),
          role: schedule.ownerRole === "admin" ? "admin" : "user",
        },
        {
          projectId: String(schedule.projectId),
          workflowId: String(schedule.workflowId),
          triggerType: "schedule",
          scheduleBucket,
          hostedTaskUid: String(cronUser.taskUid),
        }
      );
    } catch (error) {
      if (error instanceof ScheduleSupersededError)
        return res.json({ ok: true, skipped: "orphan_or_paused" });
      const [concurrentRuns] = await db().query<mysql.RowDataPacket[]>(
        "SELECT id,status FROM dataflow_run WHERE workflowId=? AND scheduleBucket=? LIMIT 1",
        [schedule.workflowId, scheduleBucket]
      );
      if (concurrentRuns[0])
        return res.json({
          ok: true,
          duplicate: true,
          runId: concurrentRuns[0].id,
          status: concurrentRuns[0].status,
        });
      throw error;
    }
    await db().query(
      "UPDATE dataflow_schedule SET lastTriggeredAt=NOW(),lastRunId=?,updatedAt=NOW() WHERE id=? AND schedulerType='hosted' AND scheduleCronTaskUid=?",
      [result.runId, schedule.id, cronUser.taskUid]
    );
    return res.json({ ok: true, runId: result.runId });
  } catch (error) {
    const details = {
      error: error instanceof Error ? error.message : "调度执行失败。",
      timestamp: new Date().toISOString(),
      path: req.path,
    };
    return res.status(500).json(details);
  }
}
