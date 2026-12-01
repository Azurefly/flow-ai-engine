import { randomUUID } from "node:crypto";
import mysql from "mysql2/promise";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { User } from "../drizzle/schema";
import type { TrpcContext } from "./_core/context";
import { appRouter } from "./routers";
import type { WorkflowDefinition, WorkflowNode } from "./workflow-compiler";
import { drainWorkflowJobs, stopWorkflowWorker } from "./workflow-worker";

function caller(user: User) {
  return appRouter.createCaller({
    user,
    requestId: randomUUID(),
    req: { headers: {}, protocol: "https" },
    res: {},
  } as unknown as TrpcContext);
}

function graph(items: [string, WorkflowNode["type"], Record<string, unknown>][], routes: [string, string, string?][]): WorkflowDefinition {
  return {
    schemaVersion: 1,
    viewport: { x: 0, y: 0, zoom: 1 },
    settings: {},
    nodes: items.map(([id, type, config], index) => ({
      id, type, name: id, config, position: { x: index * 180, y: 160 },
    })),
    edges: routes.map(([sourceNodeId, targetNodeId, sourceHandle = "default"]) => ({
      id: `${sourceNodeId}-${targetNodeId}`, sourceNodeId, targetNodeId, sourceHandle,
    })),
  };
}

function alarmReview(operatorId: number, version: string) {
  return graph([
    ["start", "start", {}],
    ["received", "state", { stateCode: "RECEIVED", displayName: "待核查", stateType: "business" }],
    ["review", "operate", {
      nodeDh: "ALARM_REVIEW", czmc: "核查设备报警", assigneeMode: "user", assigneeUserId: operatorId,
      signMode: "single", bdcz: { hqhqsz: "", hqtgbfb: 100 },
      outcomeMode: "explicit",
      outcomes: [
        { code: "approved", label: "关闭报警", sourceHandle: "approved", decision: "approved" },
        { code: "rejected", label: "退回重查", sourceHandle: "rejected", decision: "rejected", requireComment: true },
      ],
    }],
    ["closed", "state", { stateCode: "CLOSED", displayName: "已关闭", stateType: "terminal" }],
    ["returned", "state", { stateCode: "RETURNED", displayName: "已退回", stateType: "terminal" }],
    ["end", "end", { resultTemplate: { version, alarmId: "{{input.alarmId}}" } }],
  ], [
    ["start", "received"], ["received", "review"], ["review", "closed", "approved"],
    ["review", "returned", "rejected"], ["closed", "end"], ["returned", "end"],
  ]);
}

function alarmDispatch(child: { id: string; version: number; planHash: string }) {
  return graph([
    ["start", "start", {}],
    ["dispatch", "subflow", {
      executionMode: "durable_child", subflowId: child.id, childVersion: child.version,
      childPlanHash: child.planHash, input: "{{input}}",
    }],
    ["end", "end", { resultTemplate: "{{nodes.dispatch}}" }],
  ], [["start", "dispatch"], ["dispatch", "end"]]);
}

describe("发布前业务场景的报警父子流程", () => {
  const code = randomUUID().slice(0, 8).toUpperCase();
  const projects: string[] = [];
  const workflowIds: string[] = [];
  const users: User[] = [];
  let pool: mysql.Pool;
  let owner: ReturnType<typeof caller>;
  let operator: ReturnType<typeof caller>;
  let parentViewer: ReturnType<typeof caller>;
  let projectId: string;
  let foreignProjectId: string;

  beforeAll(async () => {
    pool = mysql.createPool(process.env.DATABASE_URL!);
    for (const [suffix, role] of [["owner", "admin"], ["operator", "user"], ["viewer", "user"]]) {
      const username = `scenario_child_${code}_${suffix}`;
      const [inserted] = await pool.execute<mysql.ResultSetHeader>(
        "INSERT INTO users (openId,username,name,role,status,loginMethod) VALUES (?,?,?,?,'active','internal')",
        [`scenario:${username}`, username, username, role]
      );
      const [[user]] = await pool.execute<(User & mysql.RowDataPacket)[]>("SELECT * FROM users WHERE id=?", [inserted.insertId]);
      users.push(user);
    }
    owner = caller(users[0]);
    operator = caller(users[1]);
    parentViewer = caller(users[2]);
    projectId = (await owner.project.create({ code: `ALARM${code}`, name: "报警试跑独立项目" })).id;
    projects.push(projectId);
    foreignProjectId = (await owner.project.create({ code: `OTHER${code}`, name: "对照项目" })).id;
    projects.push(foreignProjectId);
    vi.stubEnv("FLOW_WORKFLOW_SCENARIO_PROJECT_ID", projectId);
    await owner.project.grantMember({ projectId, userId: users[1].id, role: "operator" });
  }, 30_000);

  afterAll(async () => {
    await stopWorkflowWorker();
    vi.unstubAllEnvs();
    if (!pool) return;
    try {
      if (workflowIds.length) {
        for (const table of [
          "workflow_task_schedule", "workflow_task", "workflow_task_group", "workflow_wait_subscription",
          "workflow_participant_state", "workflow_run_alert", "workflow_state_transition", "workflow_milestone",
        ]) {
          await pool.query("DELETE FROM ?? WHERE workflowId IN (?)", [table, workflowIds]);
        }
        await pool.query("DELETE e FROM workflow_outbox_event e JOIN workflow_run r ON r.id=e.aggregateId WHERE r.workflowId IN (?)", [workflowIds]);
        await pool.query("DELETE n FROM workflow_node_run n JOIN workflow_run r ON r.id=n.runId WHERE r.workflowId IN (?)", [workflowIds]);
        for (const table of ["workflow_run", "workflow_member", "workflow_version"]) {
          await pool.query("DELETE FROM ?? WHERE workflowId IN (?)", [table, workflowIds]);
        }
        await pool.query("DELETE FROM workflow WHERE id IN (?)", [workflowIds]);
      }
      if (projects.length) {
        await pool.query("DELETE FROM project_service_endpoint WHERE projectId IN (?)", [projects]);
        await pool.query("DELETE FROM flow_project_member WHERE projectId IN (?)", [projects]);
        await pool.query("DELETE FROM flow_project WHERE id IN (?)", [projects]);
      }
      if (users.length) {
        const ids = users.map(user => user.id);
        await pool.query("DELETE FROM authorization_audit_log WHERE actorUserId IN (?) OR targetUserId IN (?)", [ids, ids]);
        await pool.query("DELETE FROM users WHERE id IN (?)", [ids]);
      }
    } finally {
      await pool.end();
    }
  }, 30_000);

  async function create(project: string, name: string, flowType: "state" | "control", definition: WorkflowDefinition) {
    const workflow = await owner.project.createWorkflow({ projectId: project, name, flowType, definition });
    workflowIds.push(workflow.id);
    return workflow;
  }

  async function publish(project: string, id: string) {
    const draft = await owner.workflow.get({ id });
    await owner.project.auditWorkflow({
      projectId: project, workflowId: id, expectedDefinitionVersion: draft.definitionVersion,
      expectedAuditStatus: draft.auditStatus, auditStatus: "approved",
    });
    const approved = await owner.workflow.get({ id });
    const published = await owner.workflow.publish({ id, expectedDefinitionVersion: approved.definitionVersion });
    const planHash = published.publishedExecutionPlanHash;
    expect(planHash).toMatch(/^[a-f0-9]{64}$/);
    return { id, version: published.definitionVersion, planHash: String(planHash) };
  }

  async function saveRequest(workflow: { id: string; definitionVersion: number }, alarmId: string) {
    const scenario = await owner.workflow.scenarioSave({
      workflowId: workflow.id,
      name: `核对报警 ${alarmId}`,
      input: { alarmId },
      assertions: [
        { kind: "runStatus", status: "success" },
        { kind: "nodeVisits", nodeId: "dispatch", count: 1 },
        { kind: "nodeVisits", nodeId: "end", count: 1 },
        { kind: "outputEquals", path: "result.alarmId", expected: alarmId },
      ],
    });
    return {
      workflowId: workflow.id, scenarioId: scenario.id, expectedRevision: scenario.revision,
      expectedDefinitionVersion: workflow.definitionVersion, requestId: randomUUID(),
    };
  }

  async function parkedChild(parentRunId: string, child: { version: number; planHash: string }) {
    return vi.waitFor(async () => {
      await drainWorkflowJobs(20);
      const parent = await owner.workflow.runDetail({ runId: parentRunId });
      expect(parent.status).toBe("waiting");
      expect(parent.childLinks).toHaveLength(1);
      const [link] = parent.childLinks;
      expect(link).toMatchObject({
        direction: "child", state: "waiting", nodeId: "dispatch", version: child.version, planHash: child.planHash,
      });
      const [[task]] = await pool.execute<mysql.RowDataPacket[]>(
        "SELECT id,assignedUserId FROM workflow_task WHERE runId=? AND nodeId='review' AND status='pending'",
        [link.runId]
      );
      expect(task?.assignedUserId).toBe(users[1].id);
      return { runId: link.runId, taskId: String(task.id), version: link.version, workflowId: link.workflowId };
    }, { timeout: 12_000, interval: 100 });
  }

  async function completeAlarm(
    parent: { id: string; runId: string },
    parentWorkflow: { id: string; definitionVersion: number },
    childTask: Awaited<ReturnType<typeof parkedChild>>,
    alarmId: string,
    decision: "approved" | "rejected"
  ) {
    const { runId: childRunId, taskId, version, workflowId } = childTask;
    await operator.task.execute({ taskId, result: { decision, comment: `核查设备报警 ${alarmId}` } });
    const report = await vi.waitFor(async () => {
      await drainWorkflowJobs(20);
      const current = await owner.workflow.scenarioReport({ workflowId: parentWorkflow.id, scenarioRunId: parent.id });
      expect(current.status).not.toBe("pending");
      return current;
    }, { timeout: 12_000, interval: 100 });
    expect(report).toMatchObject({
      runId: parent.runId, status: "passed", runStatus: "success", definitionVersion: parentWorkflow.definitionVersion,
      childRuns: [{ nodeId: "dispatch", nodeName: "dispatch", workflowId, runId: childRunId, version, childStatus: "success", attempt: 1 }],
    });
    expect(report.assertions.map(assertion => assertion.actual)).toEqual(["success", 1, 1, alarmId]);
    const [finished, child] = await Promise.all([
      owner.workflow.runDetail({ runId: parent.runId }),
      owner.workflow.runDetail({ runId: childRunId }),
    ]);
    expect(finished.status).toBe("success");
    expect(finished.finalOutputJson).toMatchObject({
      result: { status: "success", attempt: 1, result: { version: "first", alarmId } },
    });
    expect(finished.childLinks).toMatchObject([{ runId: childRunId, state: "resumed", childStatus: "success" }]);
    expect(child.status).toBe("success");
    const [[snapshot]] = await pool.execute<mysql.RowDataPacket[]>(
      "SELECT authorizationSnapshotJson FROM workflow_run WHERE id=?", [childRunId]
    );
    const authorization = snapshot.authorizationSnapshotJson;
    expect(typeof authorization === "string" ? JSON.parse(authorization) : authorization)
      .toMatchObject({ scenario: true, scenarioProjectId: projectId });
    const terminalState = decision === "approved" ? "closed" : "returned";
    const unvisitedState = decision === "approved" ? "returned" : "closed";
    const executedNodes = child.nodeRuns.filter(node => node.status === "success").map(node => node.nodeId);
    expect(executedNodes).toContain(terminalState);
    expect(executedNodes).not.toContain(unvisitedState);
    expect(child.taskActivities).toMatchObject([{
      id: taskId, nodeId: "review", status: "completed", assignedUserId: users[1].id, completedByUserId: users[1].id,
    }]);
    const [[resumptions]] = await pool.execute<mysql.RowDataPacket[]>(
      "SELECT COUNT(*) AS total FROM workflow_run_job WHERE runId=? AND jobType='resume' AND status='completed'",
      [parent.runId]
    );
    expect(Number(resumptions.total)).toBe(1);
    return report;
  }

  it("设备报警关闭和退回都等待人工子流程，继续一次，并始终运行固定发布版本", async () => {
    const child = await create(projectId, "报警核查", "state", alarmReview(users[1].id, "first"));
    const first = await publish(projectId, child.id);
    const draft = await create(projectId, "报警派发", "control", alarmDispatch(first));
    await pool.execute(
      "INSERT INTO workflow_member (id,workflowId,userId,role) VALUES (?,?,?,'viewer')",
      [randomUUID(), draft.id, users[2].id]
    );
    const firstRequest = await saveRequest(draft, `ALARM-${code}-1`);
    const initial = await owner.workflow.scenarioRun(firstRequest);
    const waiting = await parkedChild(initial.runId, first);
    const reportInput = { workflowId: draft.id, scenarioRunId: initial.id };
    await expect(owner.workflow.scenarioReport(reportInput)).resolves.toMatchObject({
      status: "pending", runStatus: "waiting",
      childRuns: [{ nodeId: "dispatch", workflowId: child.id, runId: waiting.runId, version: first.version, childStatus: "waiting" }],
    });
    await expect(parentViewer.workflow.scenarioReport(reportInput)).resolves.toMatchObject({
      status: "pending", childRuns: [],
    });

    const unpublished = await owner.workflow.unpublish({ id: child.id, expectedDefinitionVersion: first.version });
    await owner.workflow.update({
      id: child.id, expectedDefinitionVersion: unpublished.definitionVersion, definition: alarmReview(users[1].id, "second"),
    });
    const newer = await publish(projectId, child.id);
    expect(newer.version).toBeGreaterThan(first.version);
    expect(newer.planHash).not.toBe(first.planHash);

    const initialReport = await completeAlarm(initial, draft, waiting, `ALARM-${code}-1`, "approved");
    await expect(owner.workflow.scenarioRun(firstRequest)).resolves.toEqual(initial);
    await expect(owner.workflow.scenarioReport(reportInput)).resolves.toEqual(initialReport);
    await expect(parentViewer.workflow.scenarioReport(reportInput)).resolves.toMatchObject({
      status: "passed", assertions: initialReport.assertions, childRuns: [],
    });
    await expect(parentViewer.workflow.runDetail({ runId: waiting.runId })).rejects.toMatchObject({ code: "NOT_FOUND" });

    const reopened = await owner.workflow.scenarioRun(await saveRequest(draft, `ALARM-${code}-2`));
    const returning = await parkedChild(reopened.runId, first);
    await completeAlarm(reopened, draft, returning, `ALARM-${code}-2`, "rejected");
  }, 50_000);

  it("人工办理动作正确且实例成功时，错误的业务回执仍让场景失败", async () => {
    const definition = alarmReview(users[1].id, "first");
    const review = definition.nodes.find(node => node.id === "review")!;
    review.config.outcomes = [
      { code: "falseAlarm", label: "关闭误报", sourceHandle: "approved", decision: "approved" },
    ];
    definition.edges = definition.edges.filter(edge => edge.id !== "review-returned");
    definition.nodes = definition.nodes.filter(node => node.id !== "returned");
    definition.edges = definition.edges.filter(edge => edge.sourceNodeId !== "returned");
    definition.nodes.find(node => node.id === "end")!.config.resultTemplate = {
      alarmId: "{{input.alarmId}}", resolution: "已关闭",
    };
    const draft = await create(projectId, "误报回执回归", "state", definition);
    const alarmId = `ALARM-${code}-MISLABEL`;
    const scenario = await owner.workflow.scenarioSave({
      workflowId: draft.id, name: "误报必须正确结案", input: { alarmId },
      assertions: [
        { kind: "runStatus", status: "success" },
        { kind: "nodeVisits", nodeId: "end", count: 1 },
        { kind: "taskOutcome", nodeId: "review", outcome: "falseAlarm", count: 1 },
        { kind: "taskOutcome", nodeId: "review", outcome: "approved", count: 0 },
        { kind: "outputEquals", path: "alarmId", expected: alarmId },
        { kind: "outputEquals", path: "resolution", expected: "误报关闭" },
      ],
    });
    const run = await owner.workflow.scenarioRun({
      workflowId: draft.id, scenarioId: scenario.id, expectedRevision: scenario.revision,
      expectedDefinitionVersion: draft.definitionVersion, requestId: randomUUID(),
    });
    const taskId = await vi.waitFor(async () => {
      await drainWorkflowJobs(20);
      const wait = await owner.workflow.runDetail({ runId: run.runId });
      expect(wait.status).toBe("waiting");
      const task = wait.taskActivities.find(item => item.nodeId === "review" && item.status === "pending");
      expect(task).toBeDefined();
      return task!.id;
    }, { timeout: 12_000, interval: 100 });
    await operator.task.execute({ taskId, result: { decision: "approved", outcome: "falseAlarm" } });
    const report = await vi.waitFor(async () => {
      await drainWorkflowJobs(20);
      const current = await owner.workflow.scenarioReport({ workflowId: draft.id, scenarioRunId: run.id });
      expect(current.runStatus).toBe("success");
      return current;
    }, { timeout: 12_000, interval: 100 });
    expect(report.status).toBe("failed");
    expect(report.assertions.map(({ passed, actual }) => [passed, actual])).toEqual([
      [true, "success"], [true, 1], [true, 1], [true, 0], [true, alarmId], [false, "已关闭"],
    ]);
  }, 35_000);

  it.each(["external-node", "other-project"] as const)("阻断不安全的子流程绑定 %s，记录拒绝且不创建父子实例", async kind => {
    const childProject = kind === "other-project" ? foreignProjectId : projectId;
    if (kind === "external-node") {
      await owner.project.createServiceEndpoint({
        projectId, refCode: "ALARM_API", name: "报警对照服务", baseUrl: "https://example.invalid", targetEnvironment: "test",
      });
    }
    const childGraph = kind === "external-node"
      ? graph([
          ["start", "start", {}],
          ["lookup", "http", { method: "GET", url: "/alarm-review", endpointRef: "ALARM_API" }],
          ["end", "end", {}],
        ], [["start", "lookup"], ["lookup", "end"]])
      : graph([["start", "start", {}], ["end", "end", {}]], [["start", "end"]]);
    const child = await create(childProject, `报警拒绝对照 ${kind}`, "control", childGraph);
    const pinned = await publish(childProject, child.id);
    const parent = await create(projectId, `报警派发拒绝对照 ${kind}`, "control", alarmDispatch(pinned));
    const request = await saveRequest(parent, `ALARM-${code}-${kind}`);
    const reason = kind === "external-node" ? /本地节点范围/ : /独立测试项目/;
    await expect(owner.workflow.scenarioRun(request)).rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringMatching(reason) });
    await expect(owner.workflow.scenarioReport({ workflowId: parent.id, scenarioRunId: request.requestId })).resolves.toMatchObject({
      status: "failed", runId: null, runStatus: null, error: expect.stringMatching(reason), childRuns: [],
    });
    const [[runs]] = await pool.query<mysql.RowDataPacket[]>(
      "SELECT COUNT(*) AS total FROM workflow_run WHERE workflowId IN (?)", [[parent.id, child.id]]
    );
    expect(Number(runs.total)).toBe(0);
  }, 25_000);
});
