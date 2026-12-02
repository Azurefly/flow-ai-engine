import { randomUUID } from "node:crypto";
import mysql from "mysql2/promise";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { User } from "../drizzle/schema";
import type { TrpcContext } from "./_core/context";
import { appRouter } from "./routers";

function caller(user: Pick<User, "id" | "role"> | null) {
  return appRouter.createCaller({ user } as TrpcContext);
}

describe("运行大屏", () => {
  const suffix = randomUUID().slice(0, 8);
  const sharedProject = randomUUID();
  const otherProject = randomUUID();
  const archivedProject = randomUUID();
  const emptyProject = randomUUID();
  const projectIds = [sharedProject, otherProject, archivedProject, emptyProject];
  const stateWorkflow = randomUUID();
  const controlWorkflow = randomUUID();
  const dataWorkflow = randomUUID();
  const otherWorkflow = randomUUID();
  const archivedWorkflow = randomUUID();
  const standaloneWorkflow = randomUUID();
  const workflowIds = [stateWorkflow, controlWorkflow, dataWorkflow, otherWorkflow, archivedWorkflow, standaloneWorkflow];
  const userIds: number[] = [];
  let pool: mysql.Pool;
  let member: ReturnType<typeof caller>;
  let admin: ReturnType<typeof caller>;
  let memberId: number;

  beforeAll(async () => {
    pool = mysql.createPool(process.env.DATABASE_URL!);
    for (const role of ["admin", "user", "user"] as const) {
      const username = `dashboard_${suffix}_${userIds.length}`;
      const [result] = await pool.query<mysql.ResultSetHeader>(
        "INSERT INTO users (openId,username,name,role,status,loginMethod) VALUES (?,?,?,?,'active','internal')",
        [username, username, username, role]
      );
      userIds.push(result.insertId);
    }
    const [adminId, viewerId, outsiderId] = userIds;
    memberId = viewerId;
    member = caller({ id: memberId, role: "user" });
    admin = caller({ id: adminId, role: "admin" });

    await pool.query("INSERT INTO flow_project (id,ownerUserId,code,name,status) VALUES ?", [[
      [sharedProject, adminId, `shared-${suffix}`, "试点项目", "active"],
      [otherProject, outsiderId, `other-${suffix}`, "其他项目", "active"],
      [archivedProject, adminId, `archived-${suffix}`, "归档项目", "archived"],
      [emptyProject, memberId, `empty-${suffix}`, "空项目", "active"],
    ]]);
    await pool.query(
      "INSERT INTO flow_project_member (id,projectId,userId,role,effectiveFrom) VALUES (?,?,?,'viewer',UTC_TIMESTAMP()-INTERVAL 1 DAY)",
      [randomUUID(), sharedProject, memberId]
    );
    await pool.query("INSERT INTO workflow (id,projectId,ownerUserId,flowType,name,definitionJson) VALUES ?", [[
      [stateWorkflow, sharedProject, adminId, "state", "状态流程", "{}"],
      [controlWorkflow, sharedProject, adminId, "control", "控制流程", "{}"],
      [dataWorkflow, sharedProject, adminId, "data", "数据流程", "{}"],
      [otherWorkflow, otherProject, outsiderId, "control", "其他项目流程", "{}"],
      [archivedWorkflow, archivedProject, adminId, "state", "归档项目流程", "{}"],
      [standaloneWorkflow, null, adminId, "state", "独立流程", "{}"],
    ]]);

    const now = Date.now();
    await pool.query(
      "INSERT INTO workflow_run (id,workflowId,ownerUserId,flowType,status,createdAt,definitionSnapshotJson,inputJson,contextJson) VALUES ?",
      [[
        [stateWorkflow, adminId, "state", "success", 3_600_000],
        [stateWorkflow, adminId, "state", "waiting", 3_600_000],
        [controlWorkflow, adminId, "control", "blocked", 2 * 86_400_000],
        [controlWorkflow, adminId, "control", "failed", 8 * 86_400_000],
        [otherWorkflow, outsiderId, "control", "running", 3_600_000],
        [archivedWorkflow, adminId, "state", "cancelled", 3_600_000],
        [standaloneWorkflow, adminId, "state", "terminated", 3_600_000],
      ].map(([workflowId, ownerId, type, status, age]) =>
        [randomUUID(), workflowId, ownerId, type, status, new Date(now - Number(age)), "{}", "{}", "{}"]
      )]
    );
    await pool.query(
      "INSERT INTO dataflow_run (id,projectId,workflowId,status,createdAt,definitionSnapshotJson,inputJson) VALUES (?,?,?,'failed',?,'{}','{}')",
      [randomUUID(), sharedProject, dataWorkflow, new Date(now - 3_600_000)]
    );
  }, 30_000);

  afterAll(async () => {
    if (!pool) return;
    try {
      for (const table of ["dataflow_run", "workflow_run"])
        await pool.query("DELETE FROM ?? WHERE workflowId IN (?)", [table, workflowIds]);
      await pool.query("DELETE FROM workflow WHERE id IN (?)", [workflowIds]);
      await pool.query("DELETE FROM flow_project_member WHERE projectId IN (?)", [projectIds]);
      await pool.query("DELETE FROM flow_project WHERE id IN (?)", [projectIds]);
      if (userIds.length) await pool.query("DELETE FROM users WHERE id IN (?)", [userIds]);
    } finally {
      await pool.end();
    }
  }, 30_000);

  it("汇总用户可见项目的三类流程，按时间筛选并支持空项目", async () => {
    const mine = await member.workflow.dashboard({ scope: "mine", period: "7d" });
    expect(mine.canViewSystem).toBe(false);
    expect(mine.projects.map(project => project.id).sort()).toEqual([sharedProject, emptyProject].sort());
    expect(mine).toMatchObject({
      total: 4, types: { state: 2, control: 1, data: 1 },
      counts: { success: 1, waiting: 1, blocked: 1, failed: 1, running: 0 },
      busiestProjects: [{ id: sharedProject, name: "试点项目", total: 4 }],
    });
    expect(mine.trend.reduce((total, sample) => total + sample.total, 0)).toBe(4);
    await expect(member.workflow.dashboard({ scope: "project", projectId: sharedProject, period: "24h" }))
      .resolves.toMatchObject({ total: 3, types: { state: 2, control: 0, data: 1 } });
    await expect(member.workflow.dashboard({ scope: "project", projectId: sharedProject, period: "30d" }))
      .resolves.toMatchObject({ total: 5 });
    await expect(member.workflow.dashboard({ scope: "project", projectId: emptyProject, period: "7d" }))
      .resolves.toMatchObject({ total: 0, busiestProjects: [] });
  });

  it("拒绝匿名、普通用户的全系统请求和跨项目访问", async () => {
    await expect(caller(null).workflow.dashboard({ scope: "mine", period: "7d" }))
      .rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(member.workflow.dashboard({ scope: "system", period: "7d" }))
      .rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(member.workflow.dashboard({ scope: "project", projectId: otherProject, period: "7d" }))
      .rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("管理员可单选其他项目或查看全系统，个人汇总仍走项目成员范围", async () => {
    const mine = await admin.workflow.dashboard({ scope: "mine", period: "7d" });
    expect(mine).toMatchObject({ canViewSystem: true, total: 5 });
    const system = await admin.workflow.dashboard({ scope: "system", period: "7d" });
    expect(system.projects).toEqual(expect.arrayContaining([expect.objectContaining({ id: archivedProject, archived: true })]));
    expect(system.total).toBeGreaterThanOrEqual(mine.total + 2);
    expect(system.counts.terminated).toBeGreaterThanOrEqual(1);
    await expect(admin.workflow.dashboard({ scope: "project", projectId: otherProject, period: "7d" }))
      .resolves.toMatchObject({ total: 1, counts: { running: 1 } });
  });

  it("直接授权撤销后，立即从汇总和项目选择中移除数据", async () => {
    await pool.query("UPDATE flow_project_member SET revokedAt=UTC_TIMESTAMP() WHERE projectId=? AND userId=?", [sharedProject, memberId]);
    try {
      await expect(member.workflow.dashboard({ scope: "mine", period: "7d" }))
        .resolves.toMatchObject({ total: 0, projects: [{ id: emptyProject }] });
      await expect(member.workflow.dashboard({ scope: "project", projectId: sharedProject, period: "7d" }))
        .rejects.toMatchObject({ code: "FORBIDDEN" });
    } finally {
      await pool.query("UPDATE flow_project_member SET revokedAt=NULL WHERE projectId=? AND userId=?", [sharedProject, memberId]);
    }
  });
});
