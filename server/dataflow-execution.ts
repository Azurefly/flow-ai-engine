import { assertDataflowJobLease, DataflowCancelledError } from "./dataflow-job-lease";
import { prepareExternalWrite, readVersionedAsset, guardConnectorResult } from "./versioned-data-connectors";
import { withDataflowConnectorDeadline } from "./dataflow-connector-deadline";
import { sortDataflowRows } from "./dataflow-sort-rows";
import { dataflowFilter } from "../shared/dataflow-filter";
import { compileDerivedValue } from "../shared/dataflow-derive";
import { dataSourceReadiness } from "../shared/data-source-capabilities";
import { readDataflowFieldNames } from "../shared/dataflow-field-list";
import { checkDataflowQuality } from "./dataflow-quality";
import { executeBuiltinDataFunction } from "./dataflow-builtin-function";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import mysql from "mysql2/promise";
import { getSharedPool } from "./db";
import {
  assertWorkflowExecutionPlan,
  compileWorkflowDefinition,
  type WorkflowExecutionPlan,
} from "./workflow-compiler";
import { resolveTemplates } from "./workflow-engine";
import { resolveExternalSecret } from "./service-endpoint-service";
import { resolveDataflowJoinInputs } from "../shared/dataflow-join-inputs";
import { normalizeRows } from "./dataflow-dataset-rows";
import { limitDataflowOutputRows } from "./dataflow-output-limit";
import {
  assertScenarioSampleRows, assertWorkflowScenarioDefinitionSafe, maxScenarioResultRows,
  scenarioDataflowSource,
} from "./workflow-scenario-policy";
import { joinDataflowRows } from "./dataflow-join-rows";
import { dataflowReadLimit } from "../shared/dataflow-read-limit";
import { needsDataflowFile, previewDataflowOutput, readDataflowRows, sampleDataflowRows, storeDataflowRows, type ArtifactIndex } from "./dataflow-artifact-store";
import { prepareReadOnlyDataflowSql } from "./dataflow-sql-binding";
import {
  aggregateDataflowRows,
  distinctDataflowRows,
  deduplicateDataflowRows,
} from "./dataflow-row-operations";

export type JsonRecord = Record<string, unknown>;

export const id = () => randomBytes(12).toString("base64url");
export const dataflowWorkerId = `${process.pid}-${randomUUID().slice(0, 8)}`;
const dataflowLeaseSeconds = Math.max(
  30,
  Number(process.env.DATAFLOW_WORKER_LEASE_SECONDS ?? 120)
);

export type DataflowWorkerFaultPoint = "after_nodes_before_complete" | "after_file_checkpoint";

class DataflowWorkerInjectedCrash extends Error {
  constructor(point: DataflowWorkerFaultPoint) {
    super(`Injected dataflow worker crash at ${point}`);
    this.name = "DataflowWorkerInjectedCrash";
  }
}

export function injectDataflowWorkerFault(point: DataflowWorkerFaultPoint) {
  if (
    process.env.NODE_ENV === "test" &&
    process.env.DATAFLOW_WORKER_FAULT_POINT === point
  )
    throw new DataflowWorkerInjectedCrash(point);
}
export const db = () => getSharedPool();

export function parseJson(value: unknown, fallback: unknown = {}) {
  if (typeof value !== "string") return value ?? fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

export function connectorAllowedHost(host: string) {
  const allowed = String(process.env.DATA_CONNECTOR_ALLOWED_HOSTS ?? "")
    .split(",")
    .map(value => value.trim().toLowerCase())
    .filter(Boolean);
  return allowed.includes(host.toLowerCase());
}

function nodeConfig(node: any): JsonRecord {
  return (node?.config ?? node?.data?.config ?? node?.data ?? {}) as JsonRecord;
}
function rowsFromInput(values: unknown[]) {
  return values.flatMap(value =>
    normalizeRows((value as JsonRecord | undefined)?.rows ?? value)
  );
}

async function loadVerifiedConnector(projectId: string, sourceId: string) {
  const [rows] = await db().query<mysql.RowDataPacket[]>(
    "SELECT id,sourceType,status,connectionJson,credentialRef FROM data_source WHERE id=? AND projectId=? LIMIT 1",
    [sourceId, projectId]
  );
  const source = rows[0];
  if (!source) throw new Error("数据源不存在或不属于当前项目。 ");
  if (source.status === "disabled")
    throw new Error("数据源已停用，禁止执行读取。 ");
  if (source.sourceType !== "inline" && source.status !== "verified")
    throw new Error("数据源尚未通过连接测试，禁止执行读取。 ");
  const connection = parseJson(source.connectionJson, {}) as JsonRecord;
  const readiness = dataSourceReadiness({
    sourceType: source.sourceType,
    status: source.status,
    connection,
  });
  if (!readiness.ready) throw new Error(readiness.message);
  return {
    sourceType: String(source.sourceType),
    status: String(source.status),
    connection,
    credentialRef: source.credentialRef ? String(source.credentialRef) : null,
  };
}

async function withMysqlConnector<T>(
  source: { connection: JsonRecord; credentialRef: string | null },
  run: (connection: mysql.Connection) => Promise<T>
) {
  const endpoint = String(source.connection.endpoint ?? "").trim();
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw new Error("MySQL 数据源地址不是合法 URL。 ");
  }
  if (url.protocol !== "mysql:")
    throw new Error("当前仅支持 mysql:// 数据源。 ");
  const host = url.hostname.toLowerCase();
  if (!connectorAllowedHost(host))
    throw new Error("MySQL 主机不在 DATA_CONNECTOR_ALLOWED_HOSTS 白名单中。 ");
  let credentials: JsonRecord = {};
  if (source.credentialRef) {
    const secret = resolveExternalSecret(source.credentialRef);
    try {
      credentials = JSON.parse(secret) as JsonRecord;
    } catch {
      throw new Error("MySQL SecretRef 必须是 JSON 凭据对象。 ");
    }
  }
  const handle = await mysql.createConnection({
    host,
    port: Number(url.port || 3306),
    database: url.pathname.replace(/^\//, "") || undefined,
    user: String(credentials.username ?? source.connection.username ?? ""),
    password: String(credentials.password ?? ""),
    connectTimeout: 8_000,
    ssl: source.connection.ssl === true ? {} : undefined,
  });
  try {
    return await withDataflowConnectorDeadline(handle, () => run(handle));
  } finally {
    await handle.end().catch(() => undefined);
  }
}

async function readConnectorAsset(
  projectId: string,
  assetId: string,
  options: { columns?: string[]; limit?: number; inlineOnly?: boolean } = {}
) {
  const limit = dataflowReadLimit(options.limit, 200);
  const readInlineRows = (value: unknown) => {
    const rows = normalizeRows(value).slice(0, limit);
    return options.columns?.length
      ? rows.map(row =>
          Object.fromEntries(options.columns!.map(field => [field, row[field]]))
        )
      : rows;
  };
  const [assets] = await db().query<mysql.RowDataPacket[]>(
    "SELECT id,name,assetType,schemaJson,sampleJson,sourceId,status FROM data_asset WHERE id=? AND projectId=? AND status='active' LIMIT 1",
    [assetId, projectId]
  );
  const asset = assets[0];
  if (!asset) throw new Error("数据资源不存在、已停用或不属于当前项目。 ");
  if (!asset.sourceId)
    return {
      rows: readInlineRows(parseJson(asset.sampleJson, [])),
      schema: parseJson(asset.schemaJson, []),
    };
  const source = await loadVerifiedConnector(projectId, String(asset.sourceId));
  if (source.sourceType === "inline")
    return {
      rows: readInlineRows(parseJson(asset.sampleJson, [])),
      schema: parseJson(asset.schemaJson, []),
    };
  if (options.inlineOnly)
    throw new Error("场景试跑只能读取测试项目的内联数据资源。");
  if (source.sourceType !== "jdbc")
    throw new Error(
      `数据源类型 ${source.sourceType} 尚未启用数据读取 Connector。`
    );
  const identifier = String(asset.name ?? "");
  if (!/^[A-Za-z_][A-Za-z0-9_$]*$/.test(identifier))
    throw new Error("MySQL 表名必须是安全标识符。 ");
  const columns = (options.columns ?? []).map(String).filter(Boolean);
  if (columns.some(column => !/^[A-Za-z_][A-Za-z0-9_$]*$/.test(column)))
    throw new Error("Source 节点列名必须是安全标识符。 ");
  const projection = columns.length
    ? columns.map(column => `\`${column}\``).join(",")
    : "*";
  const result = await withMysqlConnector(source, connection =>
    connection.query<mysql.RowDataPacket[]>(
      `SELECT ${projection} FROM \`${identifier}\` LIMIT ?`,
      [limit]
    )
  );
  return {
    rows: normalizeRows(result[0]),
    schema: parseJson(asset.schemaJson, []),
  };
}

async function executeSqlConnector(
  projectId: string,
  sourceId: string,
  statement: string,
  parameters: JsonRecord = {},
  maxRows = 1_000
) {
  const source = await loadVerifiedConnector(projectId, sourceId);
  if (source.sourceType !== "jdbc")
    throw new Error("SQL Connector 目前仅支持已验证的 MySQL 数据源。 ");
  const limit = dataflowReadLimit(maxRows, 1000);
  const result = await withMysqlConnector(source, async connection => {
    const [modes] = await connection.execute<mysql.RowDataPacket[]>(
      "SELECT @@SESSION.sql_mode AS mode"
    );
    const { sql, values } = prepareReadOnlyDataflowSql(
      statement,
      parameters,
      String(modes[0]?.mode ?? "")
        .split(",")
        .includes("NO_BACKSLASH_ESCAPES")
    );
    return connection.execute<mysql.RowDataPacket[]>(
      `SELECT * FROM (${sql}\n) AS _flow_query LIMIT ${limit}`,
      values
    );
  });
  return normalizeRows(result[0]);
}

export function compileDataflowExecutionPlan(definition: unknown) {
  const compiled = compileWorkflowDefinition(definition, { flowType: "data" });
  if (!compiled.plan.topologicalOrder)
    throw new Error("数据流执行计划必须是无环 DAG。");
  return { plan: compiled.plan, planHash: compiled.planHash };
}

type DataflowJobOwnership = {
  id: string;
  leaseToken: string;
};

function inferDatasetSchema(output: JsonRecord) {
  if (Array.isArray(output.schema)) return output.schema;
  const rows = normalizeRows(output.rows);
  const sample = rows[0] ?? {};
  return Object.keys(sample)
    .sort()
    .map(name => ({
      name,
      type:
        sample[name] === null
          ? "null"
          : Array.isArray(sample[name])
            ? "array"
            : typeof sample[name],
    }));
}

async function loadDataflowCheckpoint(runId: string) {
  const [rows] = await db().query<mysql.RowDataPacket[]>(
    `SELECT nr.nodeId,nr.nodeType,nr.sequenceNo,nr.outputJson,a.id AS artifactId,a.format,a.partitionJson,a.rowCount
       FROM dataflow_node_run nr
       JOIN dataflow_dataset_artifact a ON a.nodeRunId=nr.id
      WHERE nr.runId=? AND nr.status='success'
      ORDER BY nr.sequenceNo`,
    [runId]
  );
  const outputs = new Map<string, JsonRecord>();
  const artifacts = new Map<string, string>();
  const external = new Map<string, { id: string; index: ArtifactIndex; count: number }>();
  const executed: JsonRecord[] = [];
  for (const row of rows) {
    const nodeId = String(row.nodeId);
    const output = parseJson(row.outputJson, {}) as JsonRecord;
    outputs.set(nodeId, output);
    artifacts.set(nodeId, String(row.artifactId));
    if (row.format === "ndjson") external.set(nodeId, {
      id: String(row.artifactId), index: parseJson(row.partitionJson, null) as ArtifactIndex, count: Number(row.rowCount),
    });
    executed.push({
      nodeId,
      nodeType: row.nodeType,
      rowCount: Number(row.rowCount),
      output,
      artifactId: String(row.artifactId),
      checkpointRestored: true,
    });
  }
  return { outputs, artifacts, external, executed };
}

async function runDataflowDefinition(
  projectId: string,
  executionPlan: WorkflowExecutionPlan,
  runId: string,
  requestId: string | null,
  ownership: DataflowJobOwnership,
  scenarioRows?: Record<string, unknown>[]
) {
  const definition = executionPlan.definition;
  const nodes: any[] = Array.isArray(definition?.nodes) ? definition.nodes : [];
  const edges: any[] = Array.isArray(definition?.edges) ? definition.edges : [];
  if (!nodes.length) throw new Error("数据流定义没有节点。 ");
  const byId = new Map(nodes.map((node: any) => [String(node.id), node]));
  const incoming = new Map<string, string[]>();
  const outgoing = new Map<string, string[]>();
  nodes.forEach((node: any) => {
    incoming.set(String(node.id), []);
    outgoing.set(String(node.id), []);
  });
  edges.forEach((edge: any) => {
    const source = String(edge.sourceNodeId ?? edge.source ?? "");
    const target = String(edge.targetNodeId ?? edge.target ?? "");
    if (byId.has(source) && byId.has(target)) {
      outgoing.get(source)?.push(target);
      incoming.get(target)?.push(source);
    }
  });
  if (!executionPlan.topologicalOrder)
    throw new Error("数据流执行计划缺少稳定拓扑顺序。");
  const queue = [...executionPlan.topologicalOrder];
  const checkpoint = await loadDataflowCheckpoint(runId);
  const outputs = checkpoint.outputs;
  const artifactByNode = checkpoint.artifacts;
  const executed = checkpoint.executed;
  while (queue.length) {
    const nodeId = queue.shift()!;
    if (outputs.has(nodeId)) continue;
    const node = byId.get(nodeId)!;
    const parentIds = incoming.get(nodeId) ?? [];
    const summaries = parentIds
      .map(parentId => outputs.get(parentId))
      .filter(Boolean) as JsonRecord[];
    const config = nodeConfig(node);
    const nodeStartedAt = Date.now();
    const sequenceNo = executionPlan.topologicalOrder.indexOf(nodeId);
    const inputArtifactIds = (incoming.get(nodeId) ?? [])
      .map(parentId => artifactByNode.get(parentId))
      .filter(Boolean) as string[];
    const startConnection = await db().getConnection();
    try {
      await startConnection.beginTransaction();
      await assertDataflowJobLease(startConnection, ownership);
      await startConnection.query(
        `INSERT INTO dataflow_node_run
          (id,runId,nodeId,sequenceNo,nodeType,status,attempt,inputJson,inputArtifactsJson,jobLeaseToken,requestId,startedAt)
         VALUES (?,?,?,?,?,'running',1,?,?,?,?,NOW())
         ON DUPLICATE KEY UPDATE status='running',attempt=attempt+1,inputJson=VALUES(inputJson),inputArtifactsJson=VALUES(inputArtifactsJson),outputJson=NULL,outputArtifactsJson=NULL,metricsJson=NULL,errorJson=NULL,rowCount=NULL,jobLeaseToken=VALUES(jobLeaseToken),requestId=VALUES(requestId),startedAt=NOW(),finishedAt=NULL,durationMs=NULL`,
        [
          id(),
          runId,
          nodeId,
          sequenceNo,
          String(node.type),
          JSON.stringify(summaries),
          JSON.stringify(inputArtifactIds),
          ownership.leaseToken,
          requestId,
        ]
      );
      await startConnection.commit();
    } catch (error) {
      await startConnection.rollback();
      throw error;
    } finally {
      startConnection.release();
    }
    let output: JsonRecord;
    try {
      const inputs = await Promise.all(parentIds.map(async parentId => {
        const summary = outputs.get(parentId)!;
        const file = checkpoint.external.get(parentId);
        return file ? { ...summary, rows: await readDataflowRows(file.id, file.index, file.count) } : summary;
      }));
      if (["start", "begin"].includes(String(node.type)))
        output = { rows: scenarioRows ?? rowsFromInput(inputs), stage: "start" };
      else if (["source", "data_source", "table"].includes(String(node.type))) {
        const assetId = String(config.assetId ?? "");
        const columns = readDataflowFieldNames(config.columns, "读取字段");
        const limit = dataflowReadLimit(config.limit, 200);
        const versionId = String(config.connectorVersionId ?? "").trim();
        const asset = versionId
          ? await readVersionedAsset({ projectId, assetId, versionId, runId, nodeId, ownership, columns, limit })
          : await readConnectorAsset(projectId, assetId, { columns, limit, inlineOnly: scenarioRows !== undefined });
        output = { ...asset, assetId, execution: "connector_read" };
      } else if (String(node.type) === "filter") {
        const rows = rowsFromInput(inputs);
        output = {
          rows: rows.filter(dataflowFilter(config)),
          operation: "filter",
        };
      } else if (
        String(node.type) === "map" ||
        String(node.type) === "project"
      ) {
        let rows = rowsFromInput(inputs);
        const columns = readDataflowFieldNames(config.columns, "输出字段");
        const mappings = Array.isArray(config.fields) ? config.fields : [];
        if (mappings.length)
          rows = rows.map(row =>
            Object.fromEntries(
              mappings
                .filter(item => item && typeof item === "object")
                .map((item: any) => [
                  String(item.target ?? item.source),
                  row[String(item.source)],
                ])
            )
          );
        else if (columns.length)
          rows = rows.map(row =>
            Object.fromEntries(columns.map(column => [column, row[column]]))
          );
        output = {
          rows: limitDataflowOutputRows(rows, config.limit),
          operation: "safe_transform",
        };
      } else if (String(node.type) === "derive") {
        const rows = rowsFromInput(inputs);
        const fields = Array.isArray(config.fields) ? config.fields : [];
        const projections = fields.map(item => ({ name: String(item.name).trim(), evaluate: compileDerivedValue(item) }));
        output = {
          rows: rows.map(row => ({ ...row, ...Object.fromEntries(projections.map(({ name, evaluate }) => [name, evaluate(row)])) })),
          operation: "derive",
        };
      } else if (String(node.type) === "join") {
        const [leftParent, rightParent] = resolveDataflowJoinInputs(
          config,
          incoming.get(nodeId) ?? [],
          true
        );
        const left = normalizeRows(inputs[parentIds.indexOf(leftParent)]?.rows ?? []);
        const right = normalizeRows(inputs[parentIds.indexOf(rightParent)]?.rows ?? []);
        const rows = joinDataflowRows(left, right, config, scenarioRows ? maxScenarioResultRows : undefined);
        output = { rows, operation: "join" };
      } else if (String(node.type) === "union") {
        let rows = rowsFromInput(inputs);
        if (String(config.mode) === "distinct")
          rows = distinctDataflowRows(rows);
        output = { rows, operation: "union" };
      } else if (String(node.type) === "aggregate") {
        output = {
          rows: aggregateDataflowRows(rowsFromInput(inputs), config),
          operation: "aggregate",
        };
      } else if (String(node.type) === "deduplicate") {
        output = {
          rows: deduplicateDataflowRows(rowsFromInput(inputs), config),
          operation: "deduplicate",
        };
      } else if (String(node.type) === "sort") {
        output = { rows: sortDataflowRows(rowsFromInput(inputs), config), operation: "sort" };
      } else if (String(node.type) === "transform") {
        let rows = rowsFromInput(inputs);
        const mappings =
          config.mappings &&
          typeof config.mappings === "object" &&
          !Array.isArray(config.mappings)
            ? (config.mappings as JsonRecord)
            : {};
        if (Object.keys(mappings).length)
          rows = rows.map(
            row =>
              resolveTemplates(mappings, {
                ...row,
                input: row,
                row,
                nodes: Object.fromEntries(outputs),
              }) as JsonRecord
          );
        if (
          config.filterField &&
          Object.prototype.hasOwnProperty.call(config, "filterValue")
        )
          rows = rows.filter(
            row =>
              String(row[String(config.filterField)]) ===
              String(config.filterValue)
          );
        const columns = readDataflowFieldNames(config.columns, "输出字段");
        if (columns.length)
          rows = rows.map(row =>
            Object.fromEntries(columns.map(column => [column, row[column]]))
          );
        output = {
          rows: limitDataflowOutputRows(rows, config.limit),
          operation: "safe_transform",
        };
      } else if (["sql", "edit_sql"].includes(String(node.type))) {
        const statement = String(
          config.statement ?? config.sql ?? config.query ?? ""
        ).trim();
        const datasourceId = String(
          config.datasourceId ?? config.sourceId ?? ""
        );
        if (!datasourceId) throw new Error("SQL 节点缺少 datasourceId。 ");
        const rows = await executeSqlConnector(
          projectId,
          datasourceId,
          statement,
          (config.parameters ?? {}) as JsonRecord,
          dataflowReadLimit(config.maxRows, 1000)
        );
        output = {
          rows,
          statement,
          execution: "mysql_read_connector",
        };
      } else if (String(node.type) === "udf") {
        const udfId = String(config.udfId ?? "");
        const [udfs] = await db().query<mysql.RowDataPacket[]>(
          "SELECT name,udfType,artifactRef FROM data_udf WHERE id=? AND projectId=? AND status='approved' LIMIT 1",
          [udfId, projectId]
        );
        if (!udfs[0]) throw new Error("UDF 不存在、未审核或不属于当前项目。 ");
        if (udfs[0].udfType !== "javascript")
          throw new Error("此函数类型尚未配置执行器，不能执行数据转换。");
        output = {
          rows: executeBuiltinDataFunction(
            rowsFromInput(inputs),
            String(udfs[0].artifactRef ?? ""),
            String(config.inputField ?? ""),
            String(config.outputField ?? "")
          ),
          udf: { name: udfs[0].name, type: udfs[0].udfType },
          execution: "builtin_transform",
        };
      } else if (String(node.type) === "quality_gate") {
        const rows = rowsFromInput(inputs);

        output = {
          rows,
          quality: checkDataflowQuality(
            rows,
            config.minRows === undefined ? 1 : config.minRows,
            config.maxNullRate === undefined ? 1 : config.maxNullRate
          ),
          operation: "quality_gate",
        };
      } else if (String(node.type) === "sink") {
        const writeMode = String(config.writeMode ?? "audit_only");
        if (!["audit_only", "receipt"].includes(writeMode))
          throw new Error("Sink 当前仅支持审计输出，拒绝未知写入模式。");
        const idempotencyKey = String(config.idempotencyKey ?? "").trim();
        if (!idempotencyKey) throw new Error("Sink 缺少幂等键模板。");
        output = {
          rows: rowsFromInput(inputs),
          stage: "sink",
          outputName: String(config.outputName ?? "result"),
          writeMode,
          idempotencyKey,
        };
      } else if (["end", "output"].includes(String(node.type)))
        output = {
          rows: rowsFromInput(inputs),
          stage: "output",
          ...(String(node.type) === "output"
            ? { outputName: String(config.outputName ?? "result").trim() }
            : inputs.length === 1 && typeof inputs[0]?.outputName === "string"
              ? { outputName: inputs[0].outputName }
              : {}),
        };
      else throw new Error(`数据流节点类型 ${String(node.type)} 尚未启用。`);
      const outputRows = normalizeRows(output.rows);
      if (scenarioRows && outputRows.length > maxScenarioResultRows)
        throw new Error(`试跑单节点最多保留 ${maxScenarioResultRows} 行，请缩小样例或增加筛选。`);
      const schema = inferDatasetSchema(output);
      const schemaHash = createHash("sha256")
        .update(JSON.stringify(schema))
        .digest("hex");
      // Freeze the reviewed write preview together with the node and its terminal artifact.
      const artifactId = id();
      const file = needsDataflowFile(outputRows) ? await storeDataflowRows(artifactId, outputRows) : undefined;
      const finishConnection = await db().getConnection();
      try {
        await finishConnection.beginTransaction();
        if (output.resourceVersion || (node.type === "sink" && output.writeMode === "receipt")) {
          await guardConnectorResult(finishConnection, {
            runId, ownership, projectId, versionId: String(config.connectorVersionId),
            assetId: output.resourceVersion ? String(config.assetId) : undefined
          });
        } else {
          await assertDataflowJobLease(finishConnection, ownership);
        }
        const [nodeRows] = await finishConnection.query<mysql.RowDataPacket[]>(
          "SELECT id,attempt FROM dataflow_node_run WHERE runId=? AND nodeId=? AND status='running' AND jobLeaseToken=? LIMIT 1 FOR UPDATE",
          [runId, nodeId, ownership.leaseToken]
        );
        const nodeRun = nodeRows[0];
        if (!nodeRun) throw new Error("数据流节点 Attempt 已失去所有权。");
        if (node.type === "sink" && output.writeMode === "receipt") {
          output.writePreview = await prepareExternalWrite(finishConnection, projectId, runId, nodeId, String(config.connectorVersionId ?? ""), outputRows);
        }
        if (file) output = previewDataflowOutput(output, artifactId, outputRows);
        const serializedOutput = JSON.stringify(output);
        await finishConnection.query(
          `INSERT INTO dataflow_dataset_artifact
            (id,runId,nodeRunId,nodeId,schemaJson,schemaHash,storageRef,format,dataJson,partitionJson,rowCount,byteCount,watermarkJson,sampleJson)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          [
            artifactId,
            runId,
            nodeRun.id,
            nodeId,
            JSON.stringify(schema),
            schemaHash,
            file ? `ndjson://${artifactId}` : `inline://dataflow/${runId}/${nodeId}`,
            file ? "ndjson" : "inline_json",
            file ? null : serializedOutput,
            file ? JSON.stringify(file.index) : null,
            outputRows.length,
            file?.bytes ?? Buffer.byteLength(serializedOutput, "utf8"),
            output.resourceVersion ? JSON.stringify(output.resourceVersion) : null,
            JSON.stringify(sampleDataflowRows(outputRows)),
          ]
        );
        for (const sourceArtifactId of inputArtifactIds) {
          await finishConnection.query(
            "INSERT IGNORE INTO dataflow_lineage_edge (id,runId,sourceArtifactId,targetArtifactId,nodeRunId,columnMappingJson) VALUES (?,?,?,?,?,?)",
            [
              id(),
              runId,
              sourceArtifactId,
              artifactId,
              nodeRun.id,
              JSON.stringify({ mode: "input_dependency" }),
            ]
          );
        }
        const metrics = {
          rowCount: outputRows.length,
          byteCount: file?.bytes ?? Buffer.byteLength(serializedOutput, "utf8"),
          durationMs: Date.now() - nodeStartedAt,
          attempt: Number(nodeRun.attempt),
        };
        const [completedNode] =
          await finishConnection.query<mysql.ResultSetHeader>(
            "UPDATE dataflow_node_run SET status='success',outputJson=?,outputArtifactsJson=?,metricsJson=?,rowCount=?,finishedAt=NOW(),durationMs=? WHERE id=? AND status='running' AND jobLeaseToken=?",
            [
              serializedOutput,
              JSON.stringify([artifactId]),
              JSON.stringify(metrics),
              outputRows.length,
              metrics.durationMs,
              nodeRun.id,
              ownership.leaseToken,
            ]
          );
        if (!completedNode.affectedRows)
          throw new Error("数据流节点完成时 Attempt 已失去所有权。");
        const checkpointJson = {
          completedNodeIds: [...Array.from(outputs.keys()), nodeId],
          artifacts: Object.fromEntries([
            ...Array.from(artifactByNode.entries()),
            [nodeId, artifactId],
          ]),
          updatedAt: new Date().toISOString(),
        };
        const [checkpointed] =
          await finishConnection.query<mysql.ResultSetHeader>(
            "UPDATE dataflow_run SET checkpointJson=? WHERE id=? AND status='running'",
            [JSON.stringify(checkpointJson), runId]
          );
        if (output.resourceVersion) await finishConnection.query("UPDATE data_connector_page SET rowsJson=JSON_ARRAY() WHERE runId=? AND nodeId=?", [runId,nodeId]);
        if (!checkpointed.affectedRows)
          throw new Error("数据流运行状态已改变，Checkpoint 未提交。");
        await finishConnection.commit();
      } catch (error) {
        await finishConnection.rollback();
        throw error;
      } finally {
        finishConnection.release();
      }
      outputs.set(nodeId, output);
      if (file) checkpoint.external.set(nodeId, { id: artifactId, index: file.index, count: outputRows.length });
      artifactByNode.set(nodeId, artifactId);
      executed.push({
        nodeId,
        nodeType: node.type,
        rowCount: outputRows.length,
        output,
        artifactId,
      });
      if (file) injectDataflowWorkerFault("after_file_checkpoint");
    } catch (error) {
      if (error instanceof DataflowCancelledError || error instanceof DataflowWorkerInjectedCrash) throw error;
      const failureConnection = await db().getConnection();
      try {
        await failureConnection.beginTransaction();
        await assertDataflowJobLease(failureConnection, ownership);
        await failureConnection.query(
        "UPDATE dataflow_node_run SET status='failed',errorJson=?,finishedAt=NOW(),durationMs=? WHERE runId=? AND nodeId=? AND status='running' AND jobLeaseToken=?",
        [
          JSON.stringify({
            message: error instanceof Error ? error.message : String(error),
          }),
          Date.now() - nodeStartedAt,
          runId,
          nodeId,
          ownership.leaseToken,
        ]
        );
        await failureConnection.commit();
      } catch (failureError) {
        await failureConnection.rollback();
        throw failureError;
      } finally {
        failureConnection.release();
      }
      throw error;
    }
  }
  if (outputs.size !== nodes.length)
    throw new Error("数据流存在循环依赖或不可达节点。 ");
  const terminalNodes = nodes.filter(node => !(outgoing.get(String(node.id)) ?? []).length);
  const terminal = terminalNodes.flatMap((node): JsonRecord[] => {
      const output = outputs.get(String(node.id));
      return output
        ? [{
            ...output,
            nodeId: String(node.id),
            nodeName: String(node.name || node.id),
          }]
        : [];
    });
  const terminalArtifacts = terminalNodes
    .map(node => artifactByNode.get(String(node.id)))
    .filter(Boolean);
  if (scenarioRows && terminal.reduce((sum, item) =>
    sum + Number(item.rowCount ?? (Array.isArray(item.rows) ? item.rows.length : 0)), 0) > maxScenarioResultRows)
    throw new Error(`试跑所有终点合计最多保留 ${maxScenarioResultRows} 行，请缩小样例或增加筛选。`);
  return { terminals: terminal, terminalArtifacts, nodes: executed };
}

type ClaimedDataflowJob = {
  id: string;
  runId: string;
  projectId: string;
  leaseToken: string;
  attempt: number;
  maxAttempts: number;
  executionPlan: WorkflowExecutionPlan;
  executionPlanHash: string;
  requestId: string | null;
  scenarioRows?: Record<string, unknown>[];
};

async function claimDataflowJob(
  onlyRunId?: string
): Promise<ClaimedDataflowJob | null> {
  const connection = await db().getConnection();
  try {
    // Queue claims need current rows, not a stable range snapshot. Keep record
    // locks for lease ownership without gap locks on the moving status index.
    // This applies to the next transaction only; pooled sessions keep their default.
    await connection.query("SET TRANSACTION ISOLATION LEVEL READ COMMITTED");
    await connection.beginTransaction();
    const params: unknown[] = [];
    const runFilter = onlyRunId ? " AND j.runId=?" : "";
    if (onlyRunId) params.push(onlyRunId);
    const [rows] = await connection.query<mysql.RowDataPacket[]>(
      `SELECT j.id,j.runId,j.attempt,j.maxAttempts
         FROM dataflow_run_job j
        WHERE j.attempt<j.maxAttempts${runFilter}
          AND ((j.status='queued' AND j.availableAt<=NOW()) OR (j.status='leased' AND j.leaseExpiresAt<NOW()))
        ORDER BY j.availableAt,j.createdAt LIMIT 1 FOR UPDATE SKIP LOCKED`,
      params
    );
    const row = rows[0];
    if (!row) {
      await connection.commit();
      return null;
    }
    const [runRows] = await connection.query<mysql.RowDataPacket[]>(
      `SELECT projectId,status,executionPlanJson,executionPlanHash,executionSource,requestId,
              CASE WHEN executionSource=? THEN inputJson ELSE NULL END AS scenarioInput
         FROM dataflow_run WHERE id=? LIMIT 1 FOR UPDATE`,
      [scenarioDataflowSource, row.runId]
    );
    const lockedRun = runRows[0];
    if (!lockedRun || !["queued", "running"].includes(String(lockedRun.status))) {
      await connection.query(
        "UPDATE dataflow_run_job SET status=?,leaseToken=NULL,leaseExpiresAt=NULL,workerId=NULL,finishedAt=NOW() WHERE id=?",
        [lockedRun?.status === "cancelled" ? "cancelled" : "failed", row.id]
      );
      await connection.commit();
      return null;
    }
    Object.assign(row, lockedRun);
    const executionPlanHash = String(row.executionPlanHash ?? "");
    let executionPlan: WorkflowExecutionPlan;
    let scenarioRows: Record<string, unknown>[] | undefined;
    try {
      executionPlan = assertWorkflowExecutionPlan(
        parseJson(row.executionPlanJson, null),
        executionPlanHash,
        "data"
      );
      if (row.executionSource === scenarioDataflowSource) {
        assertWorkflowScenarioDefinitionSafe(executionPlan.definition, "data");
        const input = parseJson(row.scenarioInput, {}) as JsonRecord;
        assertScenarioSampleRows(input.rows);
        scenarioRows = input.rows ?? [];
      }
    } catch (error) {
      const details = JSON.stringify({
        message: error instanceof Error ? error.message : String(error),
        code: "DATAFLOW_EXECUTION_PLAN_INVALID",
      });
      await connection.query(
        "UPDATE dataflow_run_job SET status='failed',lastErrorJson=?,finishedAt=NOW(),leaseToken=NULL,leaseExpiresAt=NULL,workerId=NULL WHERE id=?",
        [details, row.id]
      );
      await connection.query(
        "UPDATE dataflow_run SET status='failed',errorJson=?,finishedAt=NOW() WHERE id=? AND status IN ('queued','running')",
        [details, row.runId]
      );
      await connection.commit();
      return null;
    }
    const leaseToken = randomUUID().replaceAll("-", "").slice(0, 48);
    const [claimed] = await connection.query<mysql.ResultSetHeader>(
      `UPDATE dataflow_run_job
          SET status='leased',attempt=attempt+1,leaseToken=?,leaseExpiresAt=DATE_ADD(NOW(),INTERVAL ? SECOND),workerId=?,lastErrorJson=NULL
        WHERE id=? AND ((status='queued' AND availableAt<=NOW()) OR (status='leased' AND leaseExpiresAt<NOW()))`,
      [leaseToken, dataflowLeaseSeconds, dataflowWorkerId, row.id]
    );
    if (!claimed.affectedRows) {
      await connection.rollback();
      return null;
    }
    const [leasedRun] = await connection.query<mysql.ResultSetHeader>(
      "UPDATE dataflow_run SET status='running',startedAt=COALESCE(startedAt,NOW()) WHERE id=? AND status IN ('queued','running')",
      [row.runId]
    );
    if (!leasedRun.affectedRows) throw new Error("无法取得数据流运行租约。");
    await connection.commit();
    return {
      id: String(row.id),
      runId: String(row.runId),
      projectId: String(row.projectId),
      leaseToken,
      attempt: Number(row.attempt ?? 0) + 1,
      maxAttempts: Number(row.maxAttempts ?? 3),
      executionPlan,
      executionPlanHash,
      requestId: row.requestId ? String(row.requestId) : null,
      scenarioRows,
    };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function processDataflowJob(job: ClaimedDataflowJob) {
  const renewer = setInterval(
    () => {
      void db()
        .query(
          "UPDATE dataflow_run_job SET leaseExpiresAt=DATE_ADD(NOW(),INTERVAL ? SECOND) WHERE id=? AND status='leased' AND leaseToken=?",
          [dataflowLeaseSeconds, job.id, job.leaseToken]
        )
        .catch(() => undefined);
    },
    Math.max(10_000, Math.floor((dataflowLeaseSeconds * 1000) / 3))
  );
  renewer.unref?.();
  const startedAt = Date.now();
  try {
    const output = await runDataflowDefinition(
      job.projectId,
      job.executionPlan,
      job.runId,
      job.requestId,
      { id: job.id, leaseToken: job.leaseToken },
      job.scenarioRows
    );
    injectDataflowWorkerFault("after_nodes_before_complete");
    const connection = await db().getConnection();
    try {
      await connection.beginTransaction();
      await assertDataflowJobLease(connection, job);
      const [completed] = await connection.query<mysql.ResultSetHeader>(
        "UPDATE dataflow_run_job SET status='completed',resultJson=?,leaseToken=NULL,leaseExpiresAt=NULL,finishedAt=NOW() WHERE id=? AND status='leased' AND leaseToken=?",
        [JSON.stringify(output), job.id, job.leaseToken]
      );
      if (!completed.affectedRows)
        throw new Error("数据流 Job 完成时租约已失效。");
      const [completedRun] = await connection.query<mysql.ResultSetHeader>(
        "UPDATE dataflow_run SET status='success',outputJson=?,errorJson=NULL,finishedAt=NOW(),durationMs=? WHERE id=? AND status='running'",
        [JSON.stringify(output), Date.now() - startedAt, job.runId]
      );
      if (!completedRun.affectedRows)
        throw new Error("数据流运行完成时状态已改变。");
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  } catch (error) {
    if (error instanceof DataflowCancelledError) return;
    if (error instanceof DataflowWorkerInjectedCrash) throw error;
    const details = {
      message: error instanceof Error ? error.message : String(error),
    };
    const connection = await db().getConnection();
    try {
      await connection.beginTransaction();
      await assertDataflowJobLease(connection, job);
      const retry = job.attempt < job.maxAttempts;
      const delaySeconds = Math.min(60, 2 ** Math.max(0, job.attempt - 1));
      const [updated] = await connection.query<mysql.ResultSetHeader>(
        `UPDATE dataflow_run_job
            SET status=?,lastErrorJson=?,availableAt=IF(?='queued',DATE_ADD(NOW(),INTERVAL ? SECOND),availableAt),leaseToken=NULL,leaseExpiresAt=NULL,workerId=NULL,finishedAt=IF(?='failed',NOW(),NULL)
          WHERE id=? AND status='leased' AND leaseToken=?`,
        [
          retry ? "queued" : "failed",
          JSON.stringify(details),
          retry ? "queued" : "failed",
          delaySeconds,
          retry ? "queued" : "failed",
          job.id,
          job.leaseToken,
        ]
      );
      if (!updated.affectedRows)
        throw new Error("数据流 Job 失败处理时租约已失效。");
      const [updatedRun] = await connection.query<mysql.ResultSetHeader>(
        "UPDATE dataflow_run SET status=?,errorJson=?,finishedAt=IF(?='failed',NOW(),NULL),durationMs=IF(?='failed',?,NULL) WHERE id=? AND status='running'",
        [
          retry ? "queued" : "failed",
          JSON.stringify(details),
          retry ? "queued" : "failed",
          retry ? "queued" : "failed",
          Date.now() - startedAt,
          job.runId,
        ]
      );
      if (!updatedRun.affectedRows)
        throw new Error("数据流运行失败处理时状态已改变。");
      if (!retry) await connection.query("UPDATE data_connector_page SET rowsJson=JSON_ARRAY() WHERE runId=?", [job.runId]);
      await connection.commit();
    } catch (failureError) {
      await connection.rollback();
      if (failureError instanceof DataflowCancelledError) return;
      throw failureError;
    } finally {
      connection.release();
    }
  } finally {
    clearInterval(renewer);
  }
}

export async function runDataflowJobOnce(onlyRunId?: string) {
  const job = await claimDataflowJob(onlyRunId);
  if (!job) return false;
  await processDataflowJob(job);
  return true;
}
