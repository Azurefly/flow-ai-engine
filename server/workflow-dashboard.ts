import { TRPCError } from "@trpc/server";
import type { RowDataPacket } from "mysql2";
import { z } from "zod";
import { dashboardPeriods } from "../shared/workflow-dashboard";
import { getSharedPool } from "./db";
import { ensureProjectUnitTable, listDashboardProjects, type ProjectUser } from "./project-service";

export const workflowDashboardInput = z.discriminatedUnion("scope", [
  z.object({ scope: z.literal("mine") }),
  z.object({ scope: z.literal("system") }),
  z.object({ scope: z.literal("project"), projectId: z.string().min(8).max(36) }),
]).and(z.object({ period: z.enum(["24h", "7d", "30d"]) }));

type DashboardRunGroup = RowDataPacket & {
  projectId: string | null;
  flowType: "state" | "control" | "data";
  status: keyof ReturnType<typeof emptyStatusCounts>;
  bucket: number | string;
  amount: number | string;
};

function emptyStatusCounts() {
  return { queued: 0, running: 0, waiting: 0, blocked: 0, success: 0, failed: 0, cancelled: 0, terminated: 0 };
}

export async function readWorkflowDashboard(user: ProjectUser, input: z.infer<typeof workflowDashboardInput>) {
  const canViewSystem = user.role === "admin";
  if (input.scope === "system" && !canViewSystem)
    throw new TRPCError({ code: "FORBIDDEN", message: "仅系统管理员可以查看全系统大屏。" });

  await ensureProjectUnitTable();
  const connection = await getSharedPool().getConnection();
  const now = new Date();
  const { hours, bucketHours } = dashboardPeriods[input.period];
  const from = new Date(now.getTime() - hours * 3_600_000);
  const bucketSeconds = bucketHours * 3600;
  let projects: Awaited<ReturnType<typeof listDashboardProjects>>;
  let groups: DashboardRunGroup[] = [];
  try {
    // Authorization and aggregates must use the same database snapshot.
    await connection.query("START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY");
    projects = await listDashboardProjects(user, connection);
    const selectedProjects = input.scope === "project"
      ? projects.filter(project => project.id === input.projectId)
      : projects.filter(project => project.isMember);
    if (input.scope === "project" && !selectedProjects.length)
      throw new TRPCError({ code: "FORBIDDEN", message: "项目不存在或当前账号无权查看大屏。" });

    if (input.scope === "system" || selectedProjects.length) {
      const projectIds = selectedProjects.map(project => project.id);
      const workflowScope = input.scope === "system" ? "" : "AND w.projectId IN (?)";
      const dataScope = input.scope === "system" ? "" : "AND r.projectId IN (?)";
      const bucket = "FLOOR(UNIX_TIMESTAMP(r.createdAt) / ?) * ? AS bucket";
      const params = [bucketSeconds, bucketSeconds, from, now, ...(workflowScope ? [projectIds] : [])];
      [groups] = await connection.query<DashboardRunGroup[]>(
        `SELECT w.projectId,r.flowType,r.status,${bucket},COUNT(*) AS amount
           FROM workflow_run r JOIN workflow w ON w.id=r.workflowId
          WHERE r.createdAt>=? AND r.createdAt<=? AND r.flowType IN ('state','control') ${workflowScope}
          GROUP BY 1,2,3,4
         UNION ALL
         SELECT r.projectId,'data',r.status,${bucket},COUNT(*) AS amount
           FROM dataflow_run r
          WHERE r.createdAt>=? AND r.createdAt<=? ${dataScope}
          GROUP BY 1,2,3,4`,
        [...params, ...params]
      );
    }
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }

  const counts = emptyStatusCounts();
  const types = { state: 0, control: 0, data: 0 };
  const totalsByProject = new Map<string | null, number>();
  const trend = new Map<number, { time: number; total: number; success: number; failed: number }>();
  for (let time = Math.floor(from.getTime() / 1000 / bucketSeconds) * bucketSeconds;
    time * 1000 <= now.getTime(); time += bucketSeconds) {
    trend.set(time, { time: time * 1000, total: 0, success: 0, failed: 0 });
  }
  let total = 0;
  for (const row of groups) {
    const amount = Number(row.amount);
    total += amount;
    counts[row.status] += amount;
    types[row.flowType] += amount;
    totalsByProject.set(row.projectId, (totalsByProject.get(row.projectId) ?? 0) + amount);
    const sample = trend.get(Number(row.bucket))!;
    sample.total += amount;
    if (row.status === "success" || row.status === "failed") sample[row.status] += amount;
  }
  const projectNames = new Map(projects.map(project => [project.id, project.name]));
  const busiestProjects = Array.from(totalsByProject, ([id, amount]) => ({
    id,
    name: id === null ? "未归属项目" : projectNames.get(id) ?? "未知项目",
    total: amount,
  })).sort((a, b) => b.total - a.total || a.name.localeCompare(b.name) || (a.id ?? "").localeCompare(b.id ?? "")).slice(0, 8);

  return {
    canViewSystem,
    projects: projects.map(({ id, name, archived }) => ({ id, name, archived })),
    updatedAt: now.toISOString(),
    total,
    counts,
    types,
    trend: Array.from(trend.values()),
    busiestProjects,
  };
}
