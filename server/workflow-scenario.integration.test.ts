import { randomUUID } from "node:crypto";
import mysql from "mysql2/promise";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { User } from "../drizzle/schema";
import { createParticipantStateExample } from "../shared/participant-state-example";
import type { WorkflowScenarioAssertion } from "../shared/workflow-scenario";
import type { TrpcContext } from "./_core/context";
import { runDataflowJobOnce } from "./dataflow-execution";
import { appRouter } from "./routers";
import type { WorkflowDefinition, WorkflowNode } from "./workflow-compiler";
import { settleWorkflowCommand } from "./workflow-command-test-support";

function caller(user: User) {
  return appRouter.createCaller({
    user,
    requestId: randomUUID(),
    req: { headers: {}, protocol: "https" },
    res: {},
  } as unknown as TrpcContext);
}

type ScenarioInput = Parameters<ReturnType<typeof caller>["workflow"]["scenarioSave"]>[0]["input"];

function node(id: string, type: WorkflowNode["type"], x: number, y: number, config = {}): WorkflowNode {
  return { id, type, name: id, position: { x, y }, config };
}

function edge(sourceNodeId: string, targetNodeId: string, sourceHandle = "default") {
  return { id: `${sourceNodeId}-${targetNodeId}`, sourceNodeId, targetNodeId, sourceHandle };
}

function definition(nodes: WorkflowDefinition["nodes"], edges: WorkflowDefinition["edges"]): WorkflowDefinition {
  return { schemaVersion: 1, viewport: { x: 0, y: 0, zoom: 1 }, settings: {}, nodes, edges };
}

function controlDefinition(threshold: number) {
  return definition(
    [
      node("start", "start", 0, 180),
      node("router", "router", 220, 180, {
        nodeDh: "AMOUNT_ROUTER", lymc: "按金额选择路径", broadcast: true,
        parallelJoinNodeId: "join", defaultRoute: "default",
        routes: [
          { handle: "high", label: "高优先", target: "high", targetNodeId: "high",
            condition: { left: "{{input.amount}}", operator: "greaterThan", right: threshold } },
          { handle: "default", label: "默认", target: "fallback", targetNodeId: "fallback" },
        ],
      }),
      node("high", "transform", 450, 0, { mappings: { highVisited: true } }),
      node("fallback", "transform", 450, 360, { mappings: { fallbackVisited: true } }),
      node("join", "transform", 700, 180, { parallelForNodeId: "router" }),
      node("end", "end", 925, 180),
    ],
    [edge("start", "router"), edge("router", "high", "high"), edge("router", "fallback"),
      edge("high", "join"), edge("fallback", "join"), edge("join", "end")]
  );
}

function dataDefinition() {
  return definition(
    [
      node("start", "start", 0, 0),
      node("filter", "filter", 200, 0, { filterField: "status", operator: "equals", filterValue: "include" }),
      node("aggregate", "aggregate", 400, 0, {
        groupBy: ["region"], metrics: [{ name: "total", operation: "sum", field: "amount" }],
      }),
      node("quality", "quality_gate", 600, 0, { minRows: 2, maxNullRate: 0 }),
      node("end", "end", 800, 0),
    ],
    [edge("start", "filter"), edge("filter", "aggregate"), edge("aggregate", "quality"), edge("quality", "end")]
  );
}

describe("发布前业务场景真实数据库与 Worker", () => {
  const suffix = randomUUID().slice(0, 8);
  const envName = "FLOW_WORKFLOW_SCENARIO_PROJECT_ID";
  const usernames = ["owner", "first", "second", "reviewer"].map(role => `scenario_${suffix}_${role}`);
  let pool: mysql.Pool;
  let users: User[] = [];
  let owner: ReturnType<typeof caller>;
  let projectId: string;

  beforeAll(async () => {
    pool = mysql.createPool(process.env.DATABASE_URL!);
    for (const [index, username] of usernames.entries()) {
      await pool.execute(
        "INSERT INTO users (openId,username,name,role,status,loginMethod) VALUES (?,?,?,?,'active','internal')",
        [`scenario:${username}`, username, username, index === 0 ? "admin" : "user"]
      );
    }
    const [rows] = await pool.query<(User & mysql.RowDataPacket)[]>(
      "SELECT * FROM users WHERE username IN (?) ORDER BY id",
      [usernames]
    );
    users = rows;
    owner = caller(users[0]);
    const project = await owner.project.create({ code: `SCENARIO${suffix.toUpperCase()}`, name: "业务场景独立测试" });
    projectId = project.id;
    vi.stubEnv(envName, projectId);
    for (const user of users.slice(1, 3)) {
      await owner.project.grantMember({ projectId, userId: user.id, role: "operator" });
    }
    await owner.project.grantMember({ projectId, userId: users[3].id, role: "viewer" });
  }, 30_000);

  afterAll(async () => {
    vi.unstubAllEnvs();
    if (!pool) return;
    try {
      if (projectId) {
        const workflowScope = "IN (SELECT id FROM workflow WHERE projectId=?)";
        await pool.query(`DELETE FROM workflow_outbox_event WHERE aggregateId IN (SELECT id FROM workflow_run WHERE workflowId ${workflowScope})`, [projectId]);
        await pool.query(`DELETE FROM workflow_node_run WHERE runId IN (SELECT id FROM workflow_run WHERE workflowId ${workflowScope})`, [projectId]);
        for (const table of [
          "workflow_wait_subscription", "workflow_task_schedule", "workflow_run_alert", "workflow_task",
          "workflow_task_group", "workflow_participant_state", "workflow_state_transition",
          "workflow_run", "workflow_version", "workflow_member",
        ]) {
          await pool.query(`DELETE FROM ?? WHERE workflowId ${workflowScope}`, [table, projectId]);
        }
        await pool.query("DELETE m FROM dataflow_manual_receipt m JOIN dataflow_run r ON r.id=m.runId WHERE r.projectId=?", [projectId]);
        await pool.query("DELETE FROM dataflow_run WHERE projectId=?", [projectId]);
        await pool.query("DELETE FROM workflow WHERE projectId=?", [projectId]);
        await pool.query("DELETE FROM flow_project_member WHERE projectId=?", [projectId]);
        await pool.query("DELETE FROM flow_project WHERE id=?", [projectId]);
      }
      if (users.length) {
        const userIds = users.map(user => user.id);
        await pool.query("DELETE FROM authorization_audit_log WHERE actorUserId IN (?) OR targetUserId IN (?)", [userIds, userIds]);
      }
      await pool.query("DELETE FROM users WHERE username IN (?)", [usernames]);
    } finally {
      await pool.end();
    }
  }, 30_000);

  async function create(flowType: "state" | "control" | "data", workflowDefinition: WorkflowDefinition) {
    const created = await owner.project.createWorkflow({ projectId, flowType, name: `试跑 ${flowType}`, definition: workflowDefinition });
    return owner.workflow.get({ id: created.id });
  }

  async function save(workflowId: string, name: string, input: ScenarioInput, assertions: WorkflowScenarioAssertion[]) {
    return owner.workflow.scenarioSave({ workflowId, name, input, assertions });
  }

  async function start(workflowId: string, definitionVersion: number, scenario: { id: string; revision: number }) {
    return owner.workflow.scenarioRun({
      workflowId, scenarioId: scenario.id, expectedRevision: scenario.revision,
      expectedDefinitionVersion: definitionVersion, requestId: randomUUID(),
    });
  }

  async function report(workflowId: string, scenarioRunId: string) {
    return caller(users[3]).workflow.scenarioReport({ workflowId, scenarioRunId });
  }

  function finishDataRun(workflowId: string, run: { id: string; runId: string }) {
    return vi.waitFor(async () => {
      await runDataflowJobOnce(run.runId);
      const result = await report(workflowId, run.id);
      expect(result.status).not.toBe("pending");
      return result;
    }, { timeout: 10_000, interval: 50 });
  }

  it("控制流按同一个业务样例复跑，重复请求沿用同一实例，旧版本报告与断言不变", async () => {
    const workflow = await create("control", controlDefinition(1));
    const assertions: WorkflowScenarioAssertion[] = [
      { kind: "runStatus", status: "success" },
      { kind: "nodeVisits", nodeId: "high", count: 1 },
      { kind: "nodeVisits", nodeId: "fallback", count: 0 },
      { kind: "nodeVisits", nodeId: "join", count: 1 },
    ];
    const scenario = await save(workflow.id, "只有命中分支执行", { amount: 10 }, assertions);
    const viewer = caller(users[3]);
    expect(await viewer.workflow.scenarioList({ workflowId: workflow.id })).toMatchObject({
      enabled: true, canEdit: false, canRun: false, scenarios: [{ ...scenario, input: { amount: 10 } }],
    });
    await expect(viewer.workflow.scenarioSave({
      workflowId: workflow.id, name: "查看者不能保存", input: {}, assertions,
    })).rejects.toMatchObject({ code: "FORBIDDEN" });
    const request = {
      workflowId: workflow.id, scenarioId: scenario.id, expectedRevision: scenario.revision,
      expectedDefinitionVersion: workflow.definitionVersion, requestId: randomUUID(),
    };
    const [run, replay] = await Promise.all([
      owner.workflow.scenarioRun(request), owner.workflow.scenarioRun(request),
    ]);
    expect(replay).toEqual(run);
    const [[{ total }]] = await pool.execute<mysql.RowDataPacket[]>(
      "SELECT COUNT(*) AS total FROM workflow_run WHERE workflowId=? AND requestId=?",
      [workflow.id, request.requestId]
    );
    expect(Number(total)).toBe(1);
    expect((await settleWorkflowCommand(pool, { ...run, status: "queued" })).status).toBe("success");
    const firstReport = await report(workflow.id, run.id);
    expect(firstReport).toMatchObject({
      status: "passed", definitionVersion: workflow.definitionVersion, scenarioRevision: 1,
    });
    expect(firstReport.assertions.map(assertion => assertion.actual)).toEqual(["success", 1, 0, 1]);

    const changed = await owner.workflow.update({
      id: workflow.id, definition: controlDefinition(20), expectedDefinitionVersion: workflow.definitionVersion,
    });
    expect(changed.definitionVersion).toBeGreaterThan(workflow.definitionVersion);
    await expect(owner.workflow.scenarioRun({ ...request, requestId: randomUUID() })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(owner.workflow.scenarioRun(request)).resolves.toEqual(run);
    const rerun = await start(workflow.id, changed.definitionVersion, scenario);
    expect((await settleWorkflowCommand(pool, { ...rerun, status: "queued" })).status).toBe("success");
    expect(await report(workflow.id, rerun.id)).toMatchObject({
      definitionVersion: changed.definitionVersion, runStatus: "success", status: "failed",
      assertions: [
        { passed: true, actual: "success" }, { passed: false, actual: 0 },
        { passed: false, actual: 1 }, { passed: true, actual: 1 },
      ],
    });

    await expect(owner.workflow.scenarioSave({
      workflowId: workflow.id, scenarioId: scenario.id, expectedRevision: scenario.revision,
      name: "修改后的场景", input: { amount: 30 }, assertions,
    })).resolves.toMatchObject({ revision: 2 });
    await expect(report(workflow.id, run.id)).resolves.toEqual(firstReport);
    vi.stubEnv(envName, undefined);
    try {
      await expect(start(workflow.id, changed.definitionVersion, { id: scenario.id, revision: 2 }))
        .rejects.toMatchObject({ code: "FORBIDDEN" });
    } finally {
      vi.stubEnv(envName, projectId);
    }
  }, 30_000);

  it("审核先按流程版本检索最新场景证据，并在首次列表读取时结算已完成的试跑", async () => {
    const workflow = await create("control", controlDefinition(1));
    const assertions: WorkflowScenarioAssertion[] = [{ kind: "runStatus", status: "success" }];
    const scenario = await save(workflow.id, "修改前的金额场景", { amount: 10 }, assertions);
    const older = await start(workflow.id, workflow.definitionVersion, scenario);
    expect((await settleWorkflowCommand(pool, { ...older, status: "queued" })).status).toBe("success");

    const revised = await owner.workflow.scenarioSave({
      workflowId: workflow.id, scenarioId: scenario.id, expectedRevision: scenario.revision,
      name: "修改后的金额场景", input: { amount: 30 }, assertions,
    });
    const second = await save(workflow.id, "同版第二个场景", { amount: 1 }, assertions);
    const changed = await owner.workflow.update({
      id: workflow.id, definition: controlDefinition(20), expectedDefinitionVersion: workflow.definitionVersion,
    });
    const secondRun = await start(workflow.id, changed.definitionVersion, second);
    expect((await settleWorkflowCommand(pool, { ...secondRun, status: "queued" })).status).toBe("success");

    // Seed dense history while keeping the meaningful old and second-scenario runs real.
    const laterIds = Array.from({ length: 51 }, () => randomUUID()).sort();
    const rows = laterIds.map(id => [
      id, scenario.id, revised.revision, workflow.id, "control", changed.definitionVersion, "修改后的金额场景",
      "{}", JSON.stringify(assertions), users[0].id, JSON.stringify({
        status: "failed", runStatus: null, assertions: [], error: "验收夹具",
      }),
    ]);
    const valueRows = rows.map(() => "(?,?,?,?,?,?,?,?,?,?,?,DATE_ADD(CURRENT_TIMESTAMP(3), INTERVAL 1 SECOND))");
    await pool.query(
      `INSERT INTO workflow_test_scenario_run
       (id,scenarioId,scenarioRevision,workflowId,flowType,definitionVersion,scenarioName,inputJson,assertionsJson,requestedByUserId,resultJson,createdAt)
       VALUES ${valueRows.join(",")}`,
      rows.flat()
    );

    const reviewer = caller(users[3]);
    const recent = await reviewer.workflow.scenarioList({ workflowId: workflow.id });
    expect(recent.runs).toHaveLength(50);
    expect(recent.runs.every(run => run.definitionVersion === changed.definitionVersion && run.scenarioId === scenario.id)).toBe(true);
    const [[before]] = await pool.query<mysql.RowDataPacket[]>(
      "SELECT resultJson FROM workflow_test_scenario_run WHERE id=?", [older.id]
    );
    expect(before.resultJson).toBeNull();

    const oldVersion = await reviewer.workflow.scenarioList({
      workflowId: workflow.id, definitionVersion: workflow.definitionVersion,
    });
    expect(oldVersion.scenarios.find(item => item.id === scenario.id)).toMatchObject({ revision: 2 });
    expect(oldVersion.runs).toEqual([expect.objectContaining({
      id: older.id, scenarioName: "修改前的金额场景", scenarioRevision: 1,
      definitionVersion: workflow.definitionVersion, status: "passed", runStatus: "success",
    })]);
    const [[after]] = await pool.query<mysql.RowDataPacket[]>(
      "SELECT resultJson FROM workflow_test_scenario_run WHERE id=?", [older.id]
    );
    expect(JSON.parse(after.resultJson)).toMatchObject({ status: "passed", runStatus: "success" });

    const newVersion = await reviewer.workflow.scenarioList({
      workflowId: workflow.id, definitionVersion: changed.definitionVersion,
    });
    expect(newVersion.runs).toEqual([
      expect.objectContaining({ id: laterIds.at(-1), scenarioId: scenario.id, scenarioRevision: 2, status: "failed" }),
      expect.objectContaining({ id: secondRun.id, scenarioId: second.id, status: "passed", runStatus: "success" }),
    ]);
    expect(newVersion.runs.every(run => run.definitionVersion === changed.definitionVersion)).toBe(true);
    await expect(report(workflow.id, older.id))
      .resolves.toMatchObject({ scenarioRevision: 1, assertions: [{ passed: true, actual: "success" }] });
  }, 30_000);

  it("状态流报告核对正确接收人、撤回后的旧任务和重新提交终态", async () => {
    const workflow = await create("state", createParticipantStateExample());
    const scenario = await save(workflow.id, "撤回后换人", {}, [
      { kind: "runStatus", status: "success" },
      { kind: "taskCount", nodeId: "handle", count: 1, userId: users[1].id, status: "cancelled" },
      { kind: "taskCount", nodeId: "handle", count: 1, userId: users[2].id, status: "completed" },
      { kind: "taskCount", nodeId: "submit", count: 2, userId: users[0].id, status: "completed" },
    ]);
    const run = await start(workflow.id, workflow.definitionVersion, scenario);
    expect((await settleWorkflowCommand(pool, { ...run, status: "queued" })).status).toBe("waiting");
    const waitingList = await caller(users[3]).workflow.scenarioList({
      workflowId: workflow.id, definitionVersion: workflow.definitionVersion,
    });
    expect(waitingList.runs).toEqual([expect.objectContaining({
      id: run.id, status: "pending", runStatus: "waiting",
    })]);
    expect(await report(workflow.id, run.id)).toMatchObject({ status: "pending", runStatus: "waiting", assertions: [] });
    const findTask = async (nodeId: string, userId: number) => {
      const [rows] = await pool.execute<mysql.RowDataPacket[]>(
        "SELECT id,assignedUserId FROM workflow_task WHERE runId=? AND nodeId=? AND assignedUserId=? AND status IN ('pending','claimed')",
        [run.runId, nodeId, userId]
      );
      expect(rows).toHaveLength(1);
      return String(rows[0].id);
    };
    const submit = async (receiverUserId: number) => owner.task.execute({
      taskId: await findTask("submit", users[0].id), result: { decision: "approved", outcome: "submit", receiverUserId },
    });
    await submit(users[1].id);
    const oldTaskId = await findTask("handle", users[1].id);
    await owner.task.execute({
      taskId: await findTask("withdraw", users[0].id), result: { decision: "approved", outcome: "withdraw" },
    });
    await expect(caller(users[1]).task.execute({
      taskId: oldTaskId, result: { decision: "approved", outcome: "handle" },
    })).rejects.toThrow();
    await submit(users[2].id);
    await caller(users[2]).task.execute({
      taskId: await findTask("handle", users[2].id), result: { decision: "approved", outcome: "handle" },
    });
    expect((await settleWorkflowCommand(pool, { ...run, status: "queued" })).status).toBe("success");
    const result = await report(workflow.id, run.id);
    expect(result).toMatchObject({ status: "passed", runStatus: "success" });
    expect(result.assertions.map(assertion => assertion.actual)).toEqual(["success", 1, 1, 2]);
  }, 30_000);

  it("数据场景读取持久化汇总结果，质量门槛阻断时能定位失败节点", async () => {
    const workflow = await create("data", dataDefinition());
    const scenario = await save(workflow.id, "地区汇总结果", {
      rows: [
        { region: "华东", amount: 10, status: "include" },
        { region: "华东", amount: 15, status: "include" },
        { region: "华南", amount: 45, status: "include" },
        { region: "华南", amount: 1_000, status: "skip" },
      ],
    }, [
      { kind: "runStatus", status: "success" },
      { kind: "dataRowCount", where: {}, count: 2 },
      { kind: "dataRowCount", where: { region: "华东", total: 25 }, count: 1 },
      { kind: "dataRowCount", where: { region: "华南", total: 45 }, count: 1 },
    ]);
    const successfulRun = await start(workflow.id, workflow.definitionVersion, scenario);
    await vi.waitFor(async () => {
      await runDataflowJobOnce(successfulRun.runId);
      const list = await caller(users[3]).workflow.scenarioList({
        workflowId: workflow.id, definitionVersion: workflow.definitionVersion,
      });
      expect(list.runs).toEqual([expect.objectContaining({
        id: successfulRun.id, status: "passed", runStatus: "success",
      })]);
    }, { timeout: 10_000, interval: 50 });
    const result = await report(workflow.id, successfulRun.id);
    expect(result).toMatchObject({ status: "passed", runStatus: "success" });
    expect(result.assertions.map(assertion => assertion.actual)).toEqual(["success", 2, 1, 1]);

    const negative = await save(workflow.id, "质量门槛拦截", { rows: [{ region: "华东", amount: 10, status: "include" }] }, [
      { kind: "runStatus", status: "failed" },
      { kind: "failedNode", nodeId: "quality" },
      { kind: "nodeVisits", nodeId: "end", count: 0 },
    ]);
    const blockedRun = await start(workflow.id, workflow.definitionVersion, negative);
    const blocked = await finishDataRun(workflow.id, blockedRun);
    expect(blocked).toMatchObject({ status: "passed", runStatus: "failed" });
    expect(blocked.assertions.map(assertion => assertion.actual)).toEqual(["failed", true, 0]);
  }, 30_000);
});
