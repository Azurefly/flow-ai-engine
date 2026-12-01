import { randomUUID } from "node:crypto";
import mysql from "mysql2/promise";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { User } from "../drizzle/schema";
import type { TrpcContext } from "./_core/context";
import { appRouter } from "./routers";
import { settleWorkflowCommand } from "./workflow-command-test-support";
import { executableStateFixture } from "./workflow-integration-fixtures";
import type { Definition } from "./workflow-service";

function caller(user: User) {
  return appRouter.createCaller({
    user,
    requestId: randomUUID(),
    req: { headers: {}, protocol: "https" },
    res: {},
  } as unknown as TrpcContext);
}

function example(flowType: "state" | "control", businessKeyInput?: string): Definition {
  const definition: Definition = {
    schemaVersion: 1,
    viewport: { x: 0, y: 0, zoom: 1 },
    settings: {},
    nodes: [
      { id: "start", type: "start", name: "接收报警", position: { x: 0, y: 0 },
        config: businessKeyInput ? { businessKeyInput } : {} },
      { id: "end", type: "end", name: "关闭报警", position: { x: 300, y: 0 },
        config: { resultTemplate: { resolution: "已关闭" } } },
    ],
    edges: [{ id: "start-end", sourceNodeId: "start", targetNodeId: "end", sourceHandle: "default" }],
  };
  return flowType === "state" ? executableStateFixture(definition) : definition;
}

describe("已发布流程的业务编号", () => {
  const suffix = randomUUID().slice(0, 8).toUpperCase();
  const ownerName = `bizkey_${suffix}_owner`;
  const viewerName = `bizkey_${suffix}_viewer`;
  const projectIds: string[] = [];
  const userIds: number[] = [];
  let pool: mysql.Pool;
  let owner: ReturnType<typeof caller>;
  let viewer: ReturnType<typeof caller>;
  let projectId: string;
  let foreignProjectId: string;

  beforeAll(async () => {
    pool = mysql.createPool(process.env.DATABASE_URL!);
    await pool.query(
      "INSERT INTO users (openId,username,name,role,status,loginMethod) VALUES ?",
      [[
        [`fixture:${ownerName}`, ownerName, ownerName, "admin", "active", "internal"],
        [`fixture:${viewerName}`, viewerName, viewerName, "user", "active", "internal"],
      ]]
    );
    const [rows] = await pool.query<(User & mysql.RowDataPacket)[]>(
      "SELECT * FROM users WHERE username IN (?,?)", [ownerName, viewerName]
    );
    const ownerUser = rows.find(row => row.username === ownerName)!;
    const viewerUser = rows.find(row => row.username === viewerName)!;
    userIds.push(ownerUser.id, viewerUser.id);
    owner = caller(ownerUser);
    viewer = caller(viewerUser);
    projectId = (await owner.project.create({ code: `BIZA${suffix}`, name: "业务编号检索" })).id;
    projectIds.push(projectId);
    foreignProjectId = (await owner.project.create({ code: `BIZB${suffix}`, name: "同号异项目" })).id;
    projectIds.push(foreignProjectId);
    await owner.project.grantMember({ projectId, userId: viewerUser.id, role: "viewer" });
  }, 30_000);

  afterAll(async () => {
    if (!pool) return;
    try {
      if (projectIds.length) {
        const inProject = "IN (SELECT id FROM workflow WHERE projectId IN (?))";
        await pool.query(`DELETE FROM workflow_outbox_event WHERE aggregateId IN (SELECT id FROM workflow_run WHERE workflowId ${inProject})`, [projectIds]);
        await pool.query(`DELETE FROM workflow_node_run WHERE runId IN (SELECT id FROM workflow_run WHERE workflowId ${inProject})`, [projectIds]);
        for (const table of ["workflow_participant_state", "workflow_run", "workflow_version", "workflow_member"])
          await pool.query(`DELETE FROM ?? WHERE workflowId ${inProject}`, [table, projectIds]);
        await pool.query("DELETE FROM workflow WHERE projectId IN (?)", [projectIds]);
        await pool.query("DELETE FROM flow_project_member WHERE projectId IN (?)", [projectIds]);
        await pool.query("DELETE FROM flow_project WHERE id IN (?)", [projectIds]);
      }
      if (userIds.length) {
        await pool.query("DELETE FROM authorization_audit_log WHERE actorUserId IN (?) OR targetUserId IN (?)", [userIds, userIds]);
        await pool.query("DELETE FROM users WHERE id IN (?)", [userIds]);
      }
    } finally {
      await pool.end();
    }
  }, 30_000);

  async function publish(project: string, id: string) {
    const draft = await owner.workflow.get({ id });
    await owner.project.auditWorkflow({
      projectId: project, workflowId: id, expectedDefinitionVersion: draft.definitionVersion,
      expectedAuditStatus: draft.auditStatus, auditStatus: "approved",
    });
    const approved = await owner.workflow.get({ id });
    return owner.workflow.publish({ id, expectedDefinitionVersion: approved.definitionVersion });
  }

  async function create(project: string, flowType: "state" | "control", field?: string) {
    const workflow = await owner.project.createWorkflow({
      projectId: project, name: `报警 ${flowType} ${field ?? "旧流程"}`,
      flowType, definition: example(flowType, field),
    });
    await publish(project, workflow.id);
    return workflow.id;
  }

  async function run(workflowId: string, input: Record<string, unknown>, idempotencyKey = randomUUID()) {
    return settleWorkflowCommand(pool, await owner.workflow.run({
      workflowId, input, idempotencyKey, triggerType: "manual",
    }));
  }

  it("运行中心与工作台精确查询文本编号且保留同号合法实例与可见性", async () => {
    const workflowId = await create(projectId, "control", "alarmId");
    const otherWorkflowId = await create(foreignProjectId, "state", "alarmId");
    const key = randomUUID();
    const first = await run(workflowId, { alarmId: " 00123 " }, key);
    const second = await run(workflowId, { alarmId: "00123" });
    const numericText = await run(workflowId, { alarmId: "123" });
    await run(workflowId, { alarmId: "AbC" });
    await run(otherWorkflowId, { alarmId: "00123" });
    await expect(owner.workflow.run({
      workflowId, input: { alarmId: 123 }, idempotencyKey: key, triggerType: "manual",
    })).resolves.toMatchObject({ runId: first.runId, deduplicated: true });
    await expect(viewer.workflow.runDetail({ runId: first.runId })).resolves.toMatchObject({
      businessKey: "00123", status: "success",
    });

    const firstPage = await viewer.workflow.runHistoryPage({ workflowId, businessKey: "00123", pageSize: 1 });
    expect(firstPage.items).toHaveLength(1);
    expect(firstPage.items[0].businessKey).toBe("00123");
    expect(firstPage.nextCursor).not.toBeNull();
    const secondPage = await viewer.workflow.runHistoryPage({
      workflowId, businessKey: "00123", pageSize: 1, cursor: firstPage.nextCursor!,
    });
    expect(new Set([...firstPage.items, ...secondPage.items].map(item => item.id)))
      .toEqual(new Set([first.runId, second.runId]));
    expect(secondPage.nextCursor).toBeNull();
    expect((await viewer.workflow.runHistoryPage({ workflowId, businessKey: "123" })).items.map(item => item.id))
      .toEqual([numericText.runId]);
    expect((await viewer.workflow.runHistoryPage({ workflowId, businessKey: "abc" })).items).toEqual([]);
    await expect(viewer.workflow.runHistoryPage({ workflowId: otherWorkflowId, businessKey: "00123" }))
      .rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(new Set((await viewer.task.instancePage({ view: "all", businessKey: "00123" })).items.map(item => item.id)))
      .toEqual(new Set([first.runId, second.runId]));
  }, 50_000);

  it("使用发布版映射保存编号，缺失或非文本值无法入队，未配置的旧流程仍能运行", async () => {
    const workflowId = await create(projectId, "control", "alarmId");
    const previous = await owner.workflow.get({ id: workflowId });
    const first = await run(workflowId, { alarmId: "OLD-001" });
    const auditSnapshot = await owner.workflow.runDetail({ runId: first.runId });
    expect(auditSnapshot).toMatchObject({
      definitionVersion: previous.definitionVersion,
      executionSource: "published_plan",
      businessKey: "OLD-001",
    });
    const draft = await owner.workflow.unpublish({ id: workflowId, expectedDefinitionVersion: previous.definitionVersion });
    await owner.workflow.update({
      id: workflowId, expectedDefinitionVersion: draft.definitionVersion, definition: example("control", "ticket"),
    });
    await publish(projectId, workflowId);

    for (const input of [{ alarmId: "OLD-001" }, { ticket: 123 }, { ticket: "   " }, { ticket: "A".repeat(161) }]) {
      await expect(owner.workflow.run({ workflowId, input, idempotencyKey: randomUUID() }))
        .rejects.toMatchObject({ code: "BAD_REQUEST", message: expect.stringContaining("ticket") });
    }
    const second = await run(workflowId, { alarmId: "IGNORED", ticket: "NEW-001" });
    const all = await owner.workflow.runHistoryPage({ workflowId });
    expect(all.items).toHaveLength(2);
    expect(all.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: first.runId, businessKey: "OLD-001" }),
      expect.objectContaining({ id: second.runId, businessKey: "NEW-001" }),
    ]));
    expect((await owner.workflow.runHistoryPage({ workflowId, businessKey: "OLD-001" })).items.map(item => item.id))
      .toEqual([first.runId]);

    const legacyId = await create(projectId, "state");
    const legacy = await run(legacyId, { alarmId: "00123" });
    await expect(owner.workflow.runDetail({ runId: legacy.runId })).resolves.toMatchObject({
      businessKey: null, status: "success",
    });
    expect((await owner.workflow.runHistoryPage({ workflowId: legacyId, businessKey: "00123" })).items).toEqual([]);
  }, 50_000);
});
