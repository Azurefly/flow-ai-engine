import type { DashboardScope } from "./workflow-dashboard";

export type IdentityTab = "users" | "roles" | "audit";

export type ConsoleSection = "flows" | "runs" | "warehouse" | "system";

export type WorkbenchRunTarget = { runId: string; entryTaskId?: string };

export type ConsoleRoute =
  | { section: "flows"; view: "center" }
  | { section: "flows"; view: "workspace"; projectId: string }
  | { section: "flows"; view: "detail" | "editor"; workflowId: string }
  | ({ section: "runs"; view: "workbench" } & (
      | { taskId?: string; instance?: never }
      | { instance: WorkbenchRunTarget; taskId?: never }
    ))
  | { section: "runs"; view: "monitor"; workflowId: string; runId?: string }
  | ({ section: "runs"; view: "dashboard" } & DashboardScope)
  | { section: "warehouse" }
  | { section: "system"; view: "config" | "organization" | "agents" }
  | { section: "system"; view: "identity"; identityTab?: IdentityTab };

export const consoleSections: ConsoleSection[] = [
  "flows",
  "runs",
  "warehouse",
  "system",
];

const routeIdPattern = /^[A-Za-z0-9_-]{8,128}$/;

function decodeRouteId(segment: string | undefined): string | null {
  if (!segment) return null;
  try {
    const decoded = decodeURIComponent(segment);
    return routeIdPattern.test(decoded) ? decoded : null;
  } catch {
    return null;
  }
}

export function parseConsoleRoute(hash: string): ConsoleRoute {
  const path = hash.replace(/^#\/?/, "").split("?", 1)[0].replace(/\/+$/, "");
  const parts = path ? path.split("/") : [];

  if (parts.length === 1 && parts[0] === "flows")
    return { section: "flows", view: "center" };
  if (parts.length === 3 && parts[0] === "flows" && parts[1] === "project") {
    const projectId = decodeRouteId(parts[2]);
    if (projectId) return { section: "flows", view: "workspace", projectId };
  }
  if (parts.length === 4 && parts[0] === "flows" && parts[1] === "workflow") {
    const workflowId = decodeRouteId(parts[2]);
    const view = parts[3];
    if (workflowId && (view === "detail" || view === "editor"))
      return { section: "flows", view, workflowId };
  }
  if (parts[0] === "runs") {
    if (parts[1] === "dashboard") {
      if (parts.length === 2) return { section: "runs", view: "dashboard", scope: "mine" };
      if (parts.length === 3 && parts[2] === "system")
        return { section: "runs", view: "dashboard", scope: "system" };
      if (parts.length === 4 && parts[2] === "project") {
        const projectId = decodeRouteId(parts[3]);
        if (projectId) return { section: "runs", view: "dashboard", scope: "project", projectId };
      }
    }
    if (parts[1] === "workbench" && parts[2] === "instance") {
      const runId = decodeRouteId(parts[3]);
      if (runId && parts.length === 4)
        return { section: "runs", view: "workbench", instance: { runId } };
      if (runId && parts.length === 6 && parts[4] === "task") {
        const entryTaskId = decodeRouteId(parts[5]);
        if (entryTaskId)
          return { section: "runs", view: "workbench", instance: { runId, entryTaskId } };
      }
    }
    if (parts.length === 4 && parts[1] === "workbench" && parts[2] === "task") {
      const taskId = decodeRouteId(parts[3]);
      if (taskId) return { section: "runs", view: "workbench", taskId };
    }
    if (parts.length === 1 || (parts.length === 2 && parts[1] === "workbench"))
      return { section: "runs", view: "workbench" };
    if ((parts.length === 3 || parts.length === 4) && parts[1] === "monitor") {
      const workflowId = decodeRouteId(parts[2]);
      const runId = parts.length === 4 ? decodeRouteId(parts[3]) : undefined;
      if (workflowId && (parts.length === 3 || runId))
        return {
          section: "runs",
          view: "monitor",
          workflowId,
          ...(runId ? { runId } : {}),
        };
    }
  }
  if (parts.length === 1 && parts[0] === "warehouse")
    return { section: "warehouse" };
  if (parts[0] === "system") {
    if (parts.length === 2 && parts[1] === "agents")
      return { section: "system", view: "agents" };
    if (parts.length === 1 || (parts.length === 2 && parts[1] === "config"))
      return { section: "system", view: "config" };
    if (parts.length === 2 && parts[1] === "identity")
      return { section: "system", view: "identity" };
    if (
      parts.length === 3 &&
      parts[1] === "identity" &&
      (parts[2] === "users" || parts[2] === "roles" || parts[2] === "audit")
    )
      return { section: "system", view: "identity", identityTab: parts[2] };
    if (parts.length === 2 && parts[1] === "organization")
      return { section: "system", view: "organization" };
  }
  return { section: "flows", view: "center" };
}

export function formatConsoleRoute(route: ConsoleRoute): string {
  if (route.section === "flows") {
    if (route.view === "center") return "#/flows";
    if (route.view === "workspace")
      return `#/flows/project/${encodeURIComponent(route.projectId)}`;
    return `#/flows/workflow/${encodeURIComponent(route.workflowId)}/${route.view}`;
  }
  if (route.section === "runs") {
    if (route.view === "dashboard") {
      const base = "#/runs/dashboard";
      if (route.scope === "project") return `${base}/project/${encodeURIComponent(route.projectId)}`;
      return route.scope === "system" ? `${base}/system` : base;
    }
    if (route.view === "workbench") {
      if (route.instance) {
        const { runId, entryTaskId } = route.instance;
        const base = `#/runs/workbench/instance/${encodeURIComponent(runId)}`;
        return entryTaskId ? `${base}/task/${encodeURIComponent(entryTaskId)}` : base;
      }
      return route.taskId
        ? `#/runs/workbench/task/${encodeURIComponent(route.taskId)}` : "#/runs/workbench";
    }
    const base = `#/runs/monitor/${encodeURIComponent(route.workflowId)}`;
    return route.runId ? `${base}/${encodeURIComponent(route.runId)}` : base;
  }
  if (route.section === "warehouse") return "#/warehouse";
  if (route.view === "identity")
    return route.identityTab
      ? `#/system/identity/${route.identityTab}`
      : "#/system/identity";
  if (route.view === "organization") return "#/system/organization";
  if (route.view === "agents") return "#/system/agents";
  return "#/system";
}
