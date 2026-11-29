import { workflowReviewForTest } from "./workflow-revision-test-support";
import { workflowRevisionForTest } from "./workflow-revision-test-support";
import { randomUUID } from "node:crypto";
import mysql from "mysql2/promise";
import { afterAll, describe, expect, it } from "vitest";
import { appRouter } from "./routers";
import type { TrpcContext } from "./_core/context";
import { runDataflow, runDataflowJobOnce } from "./p2-service";

const runIntegration = process.env.DATABASE_URL ? it : it.skip;
const suffix = randomUUID().slice(0, 8);
const adminName = `p2_admin_${suffix}`;
const viewerName = `p2_viewer_${suffix}`;
const jdbcFixtureTable = `p2_jdbc_${suffix}`;
const mysqlSecretEnv = "FLOW_SECRET_TEST_DATAFLOW_MYSQL";
const originalAllowedHosts = process.env.DATA_CONNECTOR_ALLOWED_HOSTS;
let pool: mysql.Pool | undefined;
let admin: any;
let viewer: any;
let projectId: string | undefined;
let workflowId: string | undefined;
let foreignProjectId: string | undefined;

function callerFor(identity: any) {
  return appRouter.createCaller({
    user: identity,
    req: { headers: {}, protocol: "https" },
    res: {},
  } as unknown as TrpcContext);
}

describe("P2 项目数据资源与数据流", () => {
  afterAll(async () => {
    delete process.env[mysqlSecretEnv];
    if (originalAllowedHosts === undefined)
      delete process.env.DATA_CONNECTOR_ALLOWED_HOSTS;
    else process.env.DATA_CONNECTOR_ALLOWED_HOSTS = originalAllowedHosts;
    if (!pool) return;
    await pool.query("DROP TABLE IF EXISTS ??", [jdbcFixtureTable]);
    if (projectId) {
      await pool.query("DELETE FROM dataflow_schedule WHERE projectId=?", [
        projectId,
      ]);
      await pool.query("DELETE m FROM dataflow_manual_receipt m JOIN dataflow_run r ON r.id=m.runId WHERE r.projectId=?", [projectId]);
      await pool.query("DELETE FROM dataflow_run WHERE projectId=?", [
        projectId,
      ]);
      await pool.query("DELETE FROM data_asset WHERE projectId=?", [projectId]);
      await pool.query("DELETE FROM data_source WHERE projectId=?", [
        projectId,
      ]);
      await pool.query("DELETE FROM data_udf WHERE projectId=?", [projectId]);
      await pool.query("DELETE FROM data_tag WHERE projectId=?", [projectId]);
      await pool.query("DELETE FROM project_plugin WHERE projectId=?", [
        projectId,
      ]);
      await pool.query(
        "DELETE FROM workflow_version WHERE workflowId IN (SELECT id FROM workflow WHERE projectId=?)",
        [projectId]
      );
      await pool.query(
        "DELETE FROM workflow_member WHERE workflowId IN (SELECT id FROM workflow WHERE projectId=?)",
        [projectId]
      );
      await pool.query("DELETE FROM workflow WHERE projectId=?", [projectId]);
      await pool.query("DELETE FROM flow_project_member WHERE projectId=?", [
        projectId,
      ]);
      await pool.query("DELETE FROM flow_project WHERE id=?", [projectId]);
    }
    if (foreignProjectId) {
      await pool.query("DELETE FROM data_source WHERE projectId=?", [
        foreignProjectId,
      ]);
      await pool.query("DELETE FROM flow_project_member WHERE projectId=?", [
        foreignProjectId,
      ]);
      await pool.query("DELETE FROM flow_project WHERE id=?", [
        foreignProjectId,
      ]);
    }
    await pool.query(
      "DELETE FROM authorization_audit_log WHERE actorUserId IN (?,?) OR targetUserId IN (?,?)",
      [admin?.id ?? -1, viewer?.id ?? -1, admin?.id ?? -1, viewer?.id ?? -1]
    );
    await pool.query("DELETE FROM users WHERE username IN (?,?)", [
      adminName,
      viewerName,
    ]);
    await pool.end();
  });

  runIntegration(
    "资源、样本和数据流运行严格受项目边界保护",
    async () => {
      pool = mysql.createPool(process.env.DATABASE_URL!);
      await pool.query(
        "INSERT INTO users (openId,username,name,role,status,loginMethod,lastSignedIn) VALUES (?,?,?,?,?,?,NOW()),(?,?,?,?,?,?,NOW())",
        [
          `test:${adminName}`,
          adminName,
          "P2 管理员",
          "admin",
          "active",
          "internal",
          `test:${viewerName}`,
          viewerName,
          "P2 查看者",
          "user",
          "active",
          "internal",
        ]
      );
      const [users] = await pool.query<mysql.RowDataPacket[]>(
        "SELECT * FROM users WHERE username IN (?,?)",
        [adminName, viewerName]
      );
      admin = users.find(row => row.username === adminName);
      viewer = users.find(row => row.username === viewerName);
      const owner = callerFor(admin);
      const readonly = callerFor(viewer);
      const completeRun = async (input: Parameters<typeof owner.data.run>[0]) => {
        const submitted = await owner.data.run(input);
        expect(submitted).toMatchObject({ status: "queued", output: null });
        await expect(runDataflowJobOnce(submitted.runId)).resolves.toBe(true);
        const detail = await owner.data.runDetail({ projectId: input.projectId, runId: submitted.runId });
        expect(detail.status).toBe("success");
        return { ...submitted, status: detail.status, output: detail.output };
      };


      projectId = (
        await owner.project.create({
          code: `DAT${suffix.slice(0, 5).toUpperCase()}`,
          name: "P2 数据资源验收",
        })
      ).id;
      await owner.project.grantMember({
        projectId,
        userId: viewer.id,
        role: "viewer",
      });
      await expect(
        owner.data.createSource({
          projectId,
          name: "禁止明文密钥",
          sourceType: "api",
          connection: {
            endpoint: "https://example.invalid",
            token: "plaintext",
          },
        })
      ).rejects.toThrow("明文凭据");
      const sourceId = (
        await owner.data.createSource({
          projectId,
          name: "订单内联源",
          sourceType: "inline",
          connection: { description: "浏览器验收内联样本" },
        })
      ).id;
      foreignProjectId = (
        await owner.project.create({
          code: `FOR${suffix.slice(0, 5).toUpperCase()}`,
          name: "P2 跨项目边界",
        })
      ).id;
      const foreignSourceId = (
        await owner.data.createSource({
          projectId: foreignProjectId,
          name: "外部项目源",
          sourceType: "inline",
          connection: { description: "不可跨项目使用" },
        })
      ).id;
      await expect(
        owner.data.testSource({ projectId, sourceId: foreignSourceId })
      ).rejects.toThrow("不属于当前项目");
      const assetId = (
        await owner.data.createAsset({
          projectId,
          sourceId,
          name: "订单样本",
          assetType: "dataset",
          schema: [
            { name: "orderId", type: "string" },
            { name: "amount", type: "number" },
          ],
          sample: [
            { orderId: "A-01", amount: 12, ignored: "x" },
            { orderId: "A-02", amount: 34, ignored: "y" },
          ],
        })
      ).id;
      const databaseUrl = new URL(process.env.DATABASE_URL!);
      const mysqlEndpoint = `mysql://${databaseUrl.hostname}:${databaseUrl.port || "3306"}${databaseUrl.pathname}`;
      process.env.DATA_CONNECTOR_ALLOWED_HOSTS = [
        originalAllowedHosts,
        databaseUrl.hostname,
      ]
        .filter(Boolean)
        .join(",");
      process.env[mysqlSecretEnv] = JSON.stringify({
        username: decodeURIComponent(databaseUrl.username),
        password: decodeURIComponent(databaseUrl.password),
      });
      const mysqlSourceId = (
        await owner.data.createSource({
          projectId,
          name: "验收 MySQL 只读源",
          sourceType: "jdbc",
          connection: { endpoint: mysqlEndpoint },
          credentialRef: `env:${mysqlSecretEnv}`,
        })
      ).id;
      await expect(
        owner.data.testSource({ projectId, sourceId: mysqlSourceId })
      ).resolves.toMatchObject({ status: "success" });
      await owner.data.createTag({
        projectId,
        name: "关键数据",
        color: "#245FC8",
      });
      const draftUdf = await owner.data.createUdf({
        projectId,
        name: "金额标准化",
        udfType: "javascript",
        artifactRef: "builtin:trim",
        params: [{ name: "amount", type: "number" }],
        returnType: "number",
      });
      await owner.data.createPlugin({
        projectId,
        name: "表格预览",
        pluginType: "visualization",
        version: "1.0.0",
        config: { renderer: "grid" },
      });

      const view = await readonly.data.resources({ projectId });
      const choices = await readonly.data.resourceOptions({ projectId });
      expect(choices.assets).toEqual([
        {
          value: assetId,
          label: `订单样本（${assetId.slice(0, 8)}）`,
          fields: ["orderId", "amount"],
          disabled: false,
        },
      ]);
      expect(choices.sources.map(option => option.value)).toEqual([
        mysqlSourceId,
      ]);
      expect(choices.udfs).toEqual([]);
      expect(Object.keys(choices.sources[0]).sort()).toEqual([
        "label",
        "value",
      ]);
      await expect(readonly.data.updateUdf({ projectId, udfId: draftUdf.id, status: "approved" })).rejects.toThrow();
      await owner.data.updateUdf({ projectId, udfId: draftUdf.id, status: "approved" });
      expect((await readonly.data.resourceOptions({ projectId })).udfs).toMatchObject([{ value: draftUdf.id, disabled: false }]);
      await owner.data.updateUdf({ projectId, udfId: draftUdf.id, status: "disabled" });
      expect((await readonly.data.resourceOptions({ projectId })).udfs).toEqual([]);
      await pool.query(
        "UPDATE data_asset SET status='disabled' WHERE id=? AND projectId=?",
        [assetId, projectId]
      );
      expect(
        (await readonly.data.resourceOptions({ projectId })).assets
      ).toEqual([]);
      await pool.query(
        "UPDATE data_asset SET status='active' WHERE id=? AND projectId=?",
        [assetId, projectId]
      );
      await expect(
        readonly.data.resourceOptions({ projectId: foreignProjectId })
      ).rejects.toThrow();
      expect(view.sources).toHaveLength(2);
      const inlineView = view.sources.find(
        (source: any) => source.id === sourceId
      );
      expect(inlineView).toMatchObject({
        status: "draft",
        lastTestedAt: null,
      });
      expect(view.assets[0]).toMatchObject({ id: assetId, name: "订单样本" });
      expect(
        view.sources.every(
          (source: any) =>
            !Object.prototype.hasOwnProperty.call(source, "credentialRef")
        )
      ).toBe(true);
      await expect(
        readonly.data.createTag({ projectId, name: "越权标签" })
      ).rejects.toThrow("无权");

      const definition = {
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
            id: "source",
            type: "source",
            name: "读取订单样本",
            position: { x: 180, y: 0 },
            config: { assetId, columns: ["orderId", "amount"], limit: 1 },
          },
          {
            id: "transform",
            type: "transform",
            name: "选择字段",
            position: { x: 360, y: 0 },
            config: { columns: ["orderId", "amount"] },
          },
          {
            id: "end",
            type: "end",
            name: "结束",
            position: { x: 540, y: 0 },
            config: {},
          },
        ],
        edges: [
          { id: "e1", sourceNodeId: "start", targetNodeId: "source" },
          { id: "e2", sourceNodeId: "source", targetNodeId: "transform" },
          { id: "e3", sourceNodeId: "transform", targetNodeId: "end" },
        ],
      };
      workflowId = (
        await owner.project.createWorkflow({
          projectId,
          name: "订单数据流",
          flowType: "data",
          definition,
        })
      ).id;
      await owner.project.auditWorkflow({ ...(await workflowReviewForTest(workflowId)),
        projectId,
        workflowId,
        auditStatus: "approved",
      });
      await owner.workflow.publish({ expectedDefinitionVersion: await workflowRevisionForTest(workflowId), id: workflowId });
      const run = await completeRun({ projectId, workflowId });
      expect(run.status).toBe("success");
      expect((run.output.terminals[0] as any).rows).toEqual([
        { orderId: "A-01", amount: 12 },
      ]);
      const [[created]] = await pool.query<mysql.RowDataPacket[]>(
        "SELECT UNIX_TIMESTAMP(createdAt) AS epoch, TIMESTAMPDIFF(SECOND, UTC_TIMESTAMP(), NOW()) AS offsetSeconds FROM dataflow_run WHERE id=?",
        [run.runId]
      );
      const createdAt = new Date(Number(created.epoch) * 1000);
      const previousTimeZone = process.env.TZ;
      process.env.TZ = Number(created.offsetSeconds) === 28_800 ? "UTC" : "Etc/GMT-8";
      try {
        const inRange = await owner.data.runPage({
          projectId,
          workflowId,
          createdFrom: createdAt,
          createdBefore: new Date(createdAt.getTime() + 1000),
        });
        expect(inRange.items.map(row => row.id)).toEqual([run.runId]);
        const exclusiveEnd = await owner.data.runPage({
          projectId,
          workflowId,
          createdBefore: createdAt,
        });
        expect(exclusiveEnd.items).toHaveLength(0);
      } finally {
        if (previousTimeZone === undefined) delete process.env.TZ;
        else process.env.TZ = previousTimeZone;
      }
      const limitedLineage = await owner.data.runLineage({
        projectId,
        runId: run.runId,
      });
      expect(
        limitedLineage.artifacts.find(item => item.nodeId === "source")?.sample
      ).toEqual([{ orderId: "A-01", amount: 12 }]);
      const lookupAssetId = (
        await owner.data.createAsset({
          projectId,
          sourceId,
          name: "订单关联样本",
          assetType: "dataset",
          schema: [
            { name: "orderId", type: "string" },
            { name: "customer", type: "string" },
          ],
          sample: [
            { orderId: "A-01", customer: "张三" },
            { orderId: null, customer: "空键不能匹配" },
            { customer: "缺失键不能匹配" },
          ],
        })
      ).id;
      const joinLeftAssetId = (
        await owner.data.createAsset({
          projectId,
          sourceId,
          name: "关联空键样本",
          assetType: "dataset",
          schema: [
            { name: "orderId", type: "string" },
            { name: "amount", type: "number" },
          ],
          sample: [
            { orderId: "A-01", amount: 12 },
            { orderId: "A-02", amount: 34 },
            { orderId: null, amount: 7 },
            { amount: 8 },
          ],
        })
      ).id;
      const joinWorkflowId = (
        await owner.project.createWorkflow({
          projectId,
          name: "显式左右输入关联",
          flowType: "data",
          definition: {
            ...definition,
            nodes: [
              definition.nodes[0],
              { ...definition.nodes[1], config: { assetId: joinLeftAssetId } },
              {
                id: "lookup",
                type: "source",
                name: "客户资料",
                position: { x: 180, y: 200 },
                config: { assetId: lookupAssetId },
              },
              {
                id: "join",
                type: "join",
                name: "订单左关联",
                position: { x: 360, y: 0 },
                config: {
                  kind: "left",
                  leftKeys: ["orderId"],
                  rightKeys: ["orderId"],
                  leftInputNodeId: "source",
                  rightInputNodeId: "lookup",
                },
              },
              definition.nodes[3],
            ],
            edges: [
              { id: "s-left", sourceNodeId: "start", targetNodeId: "source" },
              { id: "s-right", sourceNodeId: "start", targetNodeId: "lookup" },
              // 发布排序后右侧先进入，结果仍须以订单为主表。
              { id: "a-right", sourceNodeId: "lookup", targetNodeId: "join" },
              { id: "z-left", sourceNodeId: "source", targetNodeId: "join" },
              { id: "join-end", sourceNodeId: "join", targetNodeId: "end" },
            ],
          },
        })
      ).id;
      await owner.project.auditWorkflow({ ...(await workflowReviewForTest(joinWorkflowId)),
        projectId,
        workflowId: joinWorkflowId,
        auditStatus: "approved",
      });
      await owner.workflow.publish({ expectedDefinitionVersion: await workflowRevisionForTest(joinWorkflowId), id: joinWorkflowId });
      const joined = await completeRun({
        projectId,
        workflowId: joinWorkflowId,
      });
      expect(joined.status).toBe("success");
      expect((joined.output.terminals[0] as any).rows).toEqual([
        expect.objectContaining({
          orderId: "A-01",
          amount: 12,
          customer: "张三",
        }),
        expect.objectContaining({
          orderId: "A-02",
          amount: 34,
          right_orderId: null,
          customer: null,
        }),
        expect.objectContaining({
          orderId: null,
          amount: 7,
          right_orderId: null,
          customer: null,
        }),
        expect.objectContaining({
          amount: 8,
          right_orderId: null,
          customer: null,
        }),
      ]);
      const nullableAssetId = (
        await owner.data.createAsset({
          projectId,
          sourceId,
          name: "空值聚合样本",
          assetType: "dataset",
          schema: [{ name: "amount", type: "number" }],
          sample: [{ amount: null }, { amount: 6 }, { amount: 10 }],
        })
      ).id;
      for (const empty of [false, true]) {
        const aggregateWorkflowId = (
          await owner.project.createWorkflow({
            projectId,
            name: empty ? "空输入统计" : "空值统计",
            flowType: "data",
            definition: {
              ...definition,
              nodes: [
                definition.nodes[0],
                {
                  ...definition.nodes[1],
                  config: { assetId: nullableAssetId },
                },
                ...(empty
                  ? [
                      {
                        id: "filter",
                        type: "filter",
                        name: "筛空",
                        position: { x: 270, y: 0 },
                        config: {
                          filterField: "amount",
                          operator: "equals",
                          filterValue: "missing",
                        },
                      },
                    ]
                  : []),
                {
                  id: "aggregate",
                  type: "aggregate",
                  name: "统计",
                  position: { x: 360, y: 0 },
                  config: {
                    groupBy: [],
                    metrics: [
                      { name: "rows", operation: "count" },
                      { name: "present", operation: "count", field: "amount" },
                      { name: "min", operation: "min", field: "amount" },
                      { name: "avg", operation: "avg", field: "amount" },
                    ],
                  },
                },
                definition.nodes[3],
              ],
              edges: [
                {
                  id: "s-source",
                  sourceNodeId: "start",
                  targetNodeId: "source",
                },
                ...(empty
                  ? [
                      {
                        id: "source-filter",
                        sourceNodeId: "source",
                        targetNodeId: "filter",
                      },
                    ]
                  : []),
                {
                  id: "to-agg",
                  sourceNodeId: empty ? "filter" : "source",
                  targetNodeId: "aggregate",
                },
                {
                  id: "agg-end",
                  sourceNodeId: "aggregate",
                  targetNodeId: "end",
                },
              ],
            },
          })
        ).id;
        await owner.project.auditWorkflow({ ...(await workflowReviewForTest(aggregateWorkflowId)),
          projectId,
          workflowId: aggregateWorkflowId,
          auditStatus: "approved",
        });
        await owner.workflow.publish({ expectedDefinitionVersion: await workflowRevisionForTest(aggregateWorkflowId), id: aggregateWorkflowId });
        const aggregated = await completeRun({
          projectId,
          workflowId: aggregateWorkflowId,
        });
        expect(aggregated.status).toBe("success");
        expect((aggregated.output.terminals[0] as any).rows).toEqual([
          empty
            ? { rows: 0, present: 0, min: null, avg: null }
            : { rows: 3, present: 2, min: 6, avg: 8 },
        ]);
      }
      const sqlWorkflowId = (
        await owner.project.createWorkflow({
          projectId,
          name: "真实 MySQL 参数查询",
          flowType: "data",
          definition: {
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
                id: "sql",
                type: "sql",
                name: "参数化用户查询",
                position: { x: 180, y: 0 },
                config: {
                  datasourceId: mysqlSourceId,
                  statement:
                    "SELECT username, ':ignored?' AS literal, 'update; delete' AS label, :username AS echo FROM users WHERE username=:username /* :comment ? */ -- :line ?\n",
                  parameters: { username: adminName },
                  maxRows: 10,
                },
              },
              {
                id: "end",
                type: "end",
                name: "结束",
                position: { x: 360, y: 0 },
                config: {},
              },
            ],
            edges: [
              { id: "s1", sourceNodeId: "start", targetNodeId: "sql" },
              { id: "s2", sourceNodeId: "sql", targetNodeId: "end" },
            ],
          },
        })
      ).id;
      await owner.project.auditWorkflow({ ...(await workflowReviewForTest(sqlWorkflowId)),
        projectId,
        workflowId: sqlWorkflowId,
        auditStatus: "approved",
      });
      await owner.workflow.publish({ expectedDefinitionVersion: await workflowRevisionForTest(sqlWorkflowId), id: sqlWorkflowId });
      const sqlRun = await completeRun({
        projectId,
        workflowId: sqlWorkflowId,
      });
      expect(sqlRun.status).toBe("success");
      expect((sqlRun.output.terminals[0] as any).rows).toEqual([
        {
          username: adminName,
          literal: ":ignored?",
          label: "update; delete",
          echo: adminName,
        },
      ]);
      await pool.query("CREATE TABLE ?? (username VARCHAR(64), ignoredLabel VARCHAR(64))", [jdbcFixtureTable]);
      await pool.query("INSERT INTO ?? (username,ignoredLabel) VALUES ?", [
        jdbcFixtureTable,
        [[adminName, "first"], [adminName, "second"]],
      ]);
      const jdbcAssetId = (
        await owner.data.createAsset({
          projectId,
          sourceId: mysqlSourceId,
          name: jdbcFixtureTable,
          assetType: "table",
          schema: [{ name: "username", type: "string" }],
          sample: [],
        })
      ).id;
      const jdbcReadWorkflowId = (
        await owner.project.createWorkflow({
          projectId,
          name: "MySQL字段与行数读取限制",
          flowType: "data",
          definition: {
            ...definition,
            nodes: definition.nodes.map(node =>
              node.id === "source"
                ? {
                    ...node,
                    config: {
                      assetId: jdbcAssetId,
                      columns: ["username"],
                      limit: 1,
                    },
                  }
                : node.id === "transform"
                  ? {
                      ...node,
                      config: { mappings: { account: "{{username}}" } },
                    }
                  : node
            ),
          },
        })
      ).id;
      await owner.project.auditWorkflow({ ...(await workflowReviewForTest(jdbcReadWorkflowId)),
        projectId,
        workflowId: jdbcReadWorkflowId,
        auditStatus: "approved",
      });
      await owner.workflow.publish({ expectedDefinitionVersion: await workflowRevisionForTest(jdbcReadWorkflowId), id: jdbcReadWorkflowId });
      const jdbcRead = await completeRun({
        projectId,
        workflowId: jdbcReadWorkflowId,
      });
      expect(jdbcRead.status).toBe("success");
      expect((jdbcRead.output.terminals[0] as any).rows).toEqual([
        { account: adminName },
      ]);
      const jdbcLineage = await owner.data.runLineage({
        projectId,
        runId: jdbcRead.runId,
      });
      expect(
        jdbcLineage.artifacts.find(item => item.nodeId === "source")?.sample
      ).toEqual([{ username: adminName }]);
      const digits = Array.from(
        { length: 10 },
        (_, n) => `SELECT ${n} AS n`
      ).join(" UNION ALL ");
      const batchWorkflowId = (
        await owner.project.createWorkflow({
          projectId,
          name: "完整万行执行与450行映射",
          flowType: "data",
          definition: {
            ...definition,
            nodes: [
              definition.nodes[0],
              {
                id: "sql",
                type: "edit_sql",
                name: "查询一万行",
                position: { x: 180, y: 0 },
                config: {
                  datasourceId: mysqlSourceId,
                  sql: `SELECT thousands.n*1000+hundreds.n*100+tens.n*10+ones.n+1 AS n FROM (${digits}) thousands CROSS JOIN (${digits}) hundreds CROSS JOIN (${digits}) tens CROSS JOIN (${digits}) ones ORDER BY n`,
                  maxRows: 10000,
                },
              },
              {
                id: "derive",
                type: "derive",
                name: "派生字段",
                position: { x: 220, y: 0 },
                config: { fields: [{ name: "copied", expression: "{{n}}" }] },
              },
              {
                id: "sort",
                type: "sort",
                name: "降序排序",
                position: { x: 260, y: 0 },
                config: { fields: [{ field: "copied", direction: "desc" }] },
              },
              {
                id: "project",
                type: "project",
                name: "投影保留完整输入",
                position: { x: 300, y: 0 },
                config: { fields: [{ source: "copied", target: "n" }] },
              },
              {
                id: "map",
                type: "map",
                name: "按配置保留450行",
                position: { x: 420, y: 0 },
                config: { columns: ["n"], limit: 450 },
              },
              {
                id: "transform",
                type: "transform",
                name: "转换不隐式截断",
                position: { x: 540, y: 0 },
                config: {
                  mappings: {
                    renamed: "{{input.n}}",
                    label: "序号 {{n}}",
                    metadata: { original: "{{row.n}}", fixed: true },
                  },
                },
              },
              {
                id: "aggregate",
                type: "aggregate",
                name: "统计完整450行",
                position: { x: 660, y: 0 },
                config: {
                  groupBy: [],
                  metrics: [
                    { name: "rows", operation: "count" },
                    { name: "total", operation: "sum", field: "renamed" },
                  ],
                },
              },
              definition.nodes[3],
            ],
            edges: [
              "start",
              "sql",
              "derive",
              "sort",
              "project",
              "map",
              "transform",
              "aggregate",
              "end",
            ]
              .slice(1)
              .map((targetNodeId, index) => ({
                id: `batch-${index}`,
                sourceNodeId: [
                  "start",
                  "sql",
                  "derive",
                  "sort",
                  "project",
                  "map",
                  "transform",
                  "aggregate",
                ][index],
                targetNodeId,
              })),
          },
        })
      ).id;
      await owner.project.auditWorkflow({ ...(await workflowReviewForTest(batchWorkflowId)),
        projectId,
        workflowId: batchWorkflowId,
        auditStatus: "approved",
      });
      await owner.workflow.publish({ expectedDefinitionVersion: await workflowRevisionForTest(batchWorkflowId), id: batchWorkflowId });
      const batch = await owner.data.run({
        projectId,
        workflowId: batchWorkflowId,
      });
      process.env.DATAFLOW_WORKER_FAULT_POINT = "after_file_checkpoint";
      try {
        await expect(runDataflowJobOnce(batch.runId)).rejects.toThrow("after_file_checkpoint");
      } finally {
        delete process.env.DATAFLOW_WORKER_FAULT_POINT;
      }
      await pool.execute("UPDATE dataflow_run_job SET leaseExpiresAt=DATE_SUB(NOW(),INTERVAL 1 SECOND) WHERE runId=? AND status='leased'", [batch.runId]);
      await expect(runDataflowJobOnce(batch.runId)).resolves.toBe(true);
      const batchDetail = await owner.data.runDetail({
        projectId,
        runId: batch.runId,
      });
      expect(batchDetail.status).toBe("success");
      expect((batchDetail.output.terminals[0] as any).rows).toEqual([{ rows: 450, total: 4398975 }]);
      expect(batchDetail.nodeRuns.find(node => node.nodeId === "sql")?.attempt).toBe(1);
      expect(
        Object.fromEntries(
          batchDetail.nodeRuns.map(node => [node.nodeId, node.rowCount])
        )
      ).toMatchObject({
        sql: 10000,
        derive: 10000,
        sort: 10000,
        project: 10000,
        map: 450,
        transform: 450,
        aggregate: 1,
      });
      const batchLineage = await owner.data.runLineage({
        projectId,
        runId: batch.runId,
      });
      const sqlArtifact = batchLineage.artifacts.find(
        artifact => artifact.nodeId === "sql"
      )!;
      expect(sqlArtifact.rowCount).toBe(10000);
      expect(sqlArtifact.format).toBe("ndjson");
      const page = { projectId, runId: batch.runId, artifactId: String(sqlArtifact.id), offset: 9998, limit: 10 };
      expect(await owner.data.artifactRows(page)).toEqual({ total: 10000, rows: [{ n: 9999 }, { n: 10000 }] });
      await expect(owner.data.artifactRows({ ...page, projectId: foreignProjectId })).rejects.toThrow();
      const [[stored]] = await pool.query<mysql.RowDataPacket[]>("SELECT dataJson FROM dataflow_dataset_artifact WHERE id=?", [sqlArtifact.id]);
      expect(stored.dataJson).toBeNull();
      expect(sqlArtifact.sample).toHaveLength(20);
      const mappedArtifact = batchLineage.artifacts.find(
        artifact => artifact.nodeId === "transform"
      )!;
      expect(mappedArtifact.sample[0]).toEqual({
        renamed: 10000,
        label: "序号 10000",
        metadata: { original: 10000, fixed: true },
      });
      const failedWorkflowId = (
        await owner.project.createWorkflow({
          projectId,
          name: "SQL 失败记录与重试验收",
          flowType: "data",
          definition: {
            ...definition,
            nodes: definition.nodes.map(node =>
              node.id === "source"
                ? {
                    ...node,
                    type: "sql",
                    config: {
                      datasourceId: mysqlSourceId,
                      statement: `SELECT missing_column_${suffix} FROM users`,
                      parameters: {},
                      maxRows: 1,
                    },
                  }
                : node
            ),
          },
        })
      ).id;
      await owner.project.auditWorkflow({ ...(await workflowReviewForTest(failedWorkflowId)),
        projectId,
        workflowId: failedWorkflowId,
        auditStatus: "approved",
      });
      await owner.workflow.publish({ expectedDefinitionVersion: await workflowRevisionForTest(failedWorkflowId), id: failedWorkflowId });
      const retrying = await owner.data.run({
        projectId,
        workflowId: failedWorkflowId,
      });
      expect(retrying.status).toBe("queued");
      await expect(runDataflowJobOnce(retrying.runId)).resolves.toBe(true);
      const retryRecords = await owner.data.runs({
        projectId,
        workflowId: failedWorkflowId,
      });
      expect(retryRecords[0]).toMatchObject({
        id: retrying.runId,
        status: "queued",
      });
      expect(retryRecords[0].error?.message).toContain(
        `missing_column_${suffix}`
      );
      for (let retry = 0; retry < 2; retry++) {
        await pool.query(
          "UPDATE dataflow_run_job SET availableAt=NOW() WHERE runId=? AND status='queued'",
          [retrying.runId]
        );
        await expect(runDataflowJobOnce(retrying.runId)).resolves.toBe(true);
      }
      const failedRecords = await owner.data.runs({
        projectId,
        workflowId: failedWorkflowId,
      });
      expect(failedRecords[0]).toMatchObject({
        id: retrying.runId,
        status: "failed",
      });
      expect(failedRecords[0].error?.message).toContain(
        `missing_column_${suffix}`
      );
      const failedDetail = await owner.data.runDetail({
        projectId,
        runId: retrying.runId,
      });
      expect(failedDetail.status).toBe("failed");
      expect(failedDetail.finishedAt).not.toBeNull();
      expect(
        failedDetail.nodeRuns.some(
          node => node.nodeId === "source" && node.status === "failed"
        )
      ).toBe(true);
      const [failedJobs] = await pool.query<mysql.RowDataPacket[]>(
        "SELECT status,attempt FROM dataflow_run_job WHERE runId=?",
        [retrying.runId]
      );
      expect(failedJobs[0]).toMatchObject({ status: "failed", attempt: 3 });
      await expect(runDataflowJobOnce(retrying.runId)).resolves.toBe(false);
      const [jobRows] = await pool.query<mysql.RowDataPacket[]>(
        "SELECT status,attempt,leaseToken FROM dataflow_run_job WHERE runId=?",
        [run.runId]
      );
      expect(jobRows[0]).toMatchObject({
        status: "completed",
        attempt: 1,
        leaseToken: null,
      });
      const [nodeRows] = await pool.query<mysql.RowDataPacket[]>(
        "SELECT nodeId,sequenceNo,status,attempt FROM dataflow_node_run WHERE runId=? ORDER BY sequenceNo",
        [run.runId]
      );
      expect(nodeRows).toHaveLength(4);
      expect(nodeRows.map(row => Number(row.sequenceNo))).toEqual([0, 1, 2, 3]);
      expect(
        nodeRows.every(
          row => row.status === "success" && Number(row.attempt) === 1
        )
      ).toBe(true);
      const lineage = await owner.data.runLineage({
        projectId,
        runId: run.runId,
      });
      expect(lineage.artifacts).toHaveLength(4);
      expect(lineage.lineage).toHaveLength(3);
      expect(lineage.run.checkpoint.completedNodeIds).toEqual([
        "start",
        "source",
        "transform",
        "end",
      ]);
      expect(lineage.artifacts.map((artifact: any) => artifact.nodeId)).toEqual(
        ["start", "source", "transform", "end"]
      );
      const runs = await owner.data.runs({ projectId, workflowId });
      expect(runs[0]).toMatchObject({
        id: run.runId,
        status: "success",
        triggerType: "manual",
      });
      const request = { projectId, workflowId, idempotencyKey: randomUUID(), data: { a: 1, b: 2 } };
      const [first, second] = await Promise.all([owner.data.run(request), owner.data.run({ ...request, data: { b: 2, a: 1 } })]);
      expect(second.runId).toBe(first.runId);
      expect(await owner.data.runReceipt(request)).toMatchObject({ runId: first.runId, status: "queued" });
      await expect(owner.data.run({ ...request, data: { a: 9 } })).rejects.toMatchObject({ code: "CONFLICT" });
      const [admission] = await pool.query<mysql.RowDataPacket[]>(
        "SELECT m.runId FROM dataflow_manual_receipt m JOIN dataflow_run_job j ON j.runId=m.runId WHERE m.runId=?", [first.runId]);
      expect(admission).toHaveLength(1);
      await runDataflowJobOnce(first.runId);
      expect(await owner.data.run(request)).toMatchObject({ runId: first.runId, status: "success" });
      const faultBucket = `fault:${suffix}`;
      process.env.DATAFLOW_WORKER_FAULT_POINT = "after_nodes_before_complete";
      try {
        const admitted = await runDataflow(admin, {
          projectId, workflowId, triggerType: "schedule", scheduleBucket: faultBucket,
        });
        expect(admitted.status).toBe("queued");
        await expect(runDataflowJobOnce(admitted.runId)).rejects.toThrow("Injected dataflow worker crash");
      } finally {
        delete process.env.DATAFLOW_WORKER_FAULT_POINT;
      }
      const [faultRuns] = await pool.query<mysql.RowDataPacket[]>(
        "SELECT id,status FROM dataflow_run WHERE workflowId=? AND scheduleBucket=?",
        [workflowId, faultBucket]
      );
      expect(faultRuns[0].status).toBe("running");
      const faultRunId = String(faultRuns[0].id);
      await pool.query(
        "UPDATE dataflow_run_job SET leaseExpiresAt=DATE_SUB(NOW(),INTERVAL 1 SECOND) WHERE runId=? AND status='leased'",
        [faultRunId]
      );
      await expect(runDataflowJobOnce(faultRunId)).resolves.toBe(true);
      const [recoveredRuns] = await pool.query<mysql.RowDataPacket[]>(
        "SELECT status FROM dataflow_run WHERE id=?",
        [faultRunId]
      );
      expect(recoveredRuns[0].status).toBe("success");
      const [recoveredNodes] = await pool.query<mysql.RowDataPacket[]>(
        "SELECT status,attempt FROM dataflow_node_run WHERE runId=? ORDER BY sequenceNo",
        [faultRunId]
      );
      expect(recoveredNodes).toHaveLength(4);
      expect(
        recoveredNodes.every(
          row => row.status === "success" && Number(row.attempt) === 1
        )
      ).toBe(true);
      // Contending consumers must neither deadlock on the claim index nor execute
      // one run twice; drain the queue concurrently rather than targeting IDs.
      const burst = await Promise.all(Array.from({ length: 32 }, (_, index) =>
        runDataflow(admin, { projectId: projectId!, workflowId: workflowId!, data: { index } })
      ));
      for (let wave = 0; wave < 32; wave += 1) {
        await Promise.all(Array.from({ length: 8 }, () => runDataflowJobOnce()));
        const [remaining] = await pool.query<mysql.RowDataPacket[]>(
          "SELECT id FROM dataflow_run WHERE id IN (?) AND status<>'success'", [burst.map(run => run.runId)]
        );
        if (!remaining.length) break;
      }
      const [burstJobs] = await pool.query<mysql.RowDataPacket[]>(
        "SELECT status,attempt FROM dataflow_run_job WHERE runId IN (?)", [burst.map(run => run.runId)]
      );
      expect(burstJobs).toHaveLength(32);
      expect(burstJobs.every(job => job.status === "completed" && Number(job.attempt) === 1)).toBe(true);
      const [sessionDefaults] = await pool.query<mysql.RowDataPacket[]>("SELECT @@session.transaction_isolation AS isolation");
      expect(sessionDefaults[0].isolation).toBe("REPEATABLE-READ");
      const scheduleBucket = `trusted-task:${new Date().toISOString().slice(0, 16)}`;
      const scheduled = await runDataflow(admin, {
        projectId,
        workflowId,
        triggerType: "schedule",
        scheduleBucket,
      });
      await expect(
        runDataflow(admin, {
          projectId,
          workflowId,
          triggerType: "schedule",
          scheduleBucket,
        })
      ).rejects.toThrow();
      const [duplicateRows] = await pool.query<mysql.RowDataPacket[]>(
        "SELECT id FROM dataflow_run WHERE workflowId=? AND scheduleBucket=?",
        [workflowId, scheduleBucket]
      );
      expect(duplicateRows).toHaveLength(1);
      expect(duplicateRows[0].id).toBe(scheduled.runId);
      await expect(
        owner.data.saveScheduleDraft({
          projectId,
          workflowId,
          cronExpression: "0 0 9 * * *",
        })
      ).resolves.toMatchObject({
        status: "paused",
        cronExpression: "0 0 9 * * *",
      });
      await expect(
        owner.data.saveScheduleDraft({
          projectId,
          workflowId,
          cronExpression: "0 9 * * *",
        })
      ).rejects.toThrow("6 段 UTC");
      await expect(
        readonly.data.saveScheduleDraft({
          projectId,
          workflowId,
          cronExpression: "0 0 9 * * *",
        })
      ).rejects.toThrow("无权");
      const schedules = await owner.data.schedules({ projectId });
      expect(schedules[0]).toMatchObject({
        workflowId,
        status: "paused",
        cronExpression: "0 0 9 * * *",
        schedulerType: "internal",
        taskConfigured: true,
      });
    },
    90_000
  );
});
