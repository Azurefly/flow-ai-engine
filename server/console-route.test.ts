import { describe, expect, it } from "vitest";
import {
  formatConsoleRoute,
  parseConsoleRoute,
  type ConsoleRoute,
} from "../shared/console-route";

describe("console hash routes", () => {
  const routes: ConsoleRoute[] = [
    { section: "flows", view: "center" },
    { section: "flows", view: "workspace", projectId: "project_1234" },
    { section: "flows", view: "detail", workflowId: "workflow_1234" },
    { section: "flows", view: "editor", workflowId: "workflow_1234" },
    { section: "runs", view: "workbench" },
    { section: "runs", view: "workbench", taskId: "task_123456" },
    { section: "runs", view: "workbench", instance: { runId: "run_12345678" } },
    {
      section: "runs",
      view: "workbench",
      instance: { runId: "run_12345678", entryTaskId: "task_123456" },
    },
    { section: "runs", view: "monitor", workflowId: "workflow_1234" },
    { section: "runs", view: "dashboard", scope: "mine" },
    { section: "runs", view: "dashboard", scope: "system" },
    { section: "runs", view: "dashboard", scope: "project", projectId: "project_1234" },
    {
      section: "runs",
      view: "monitor",
      workflowId: "workflow_1234",
      runId: "run_12345678",
    },
    { section: "warehouse" },
    { section: "system", view: "config" },
    { section: "system", view: "agents" },
    { section: "system", view: "identity" },
    { section: "system", view: "identity", identityTab: "users" },
    { section: "system", view: "identity", identityTab: "roles" },
    { section: "system", view: "identity", identityTab: "audit" },
    { section: "system", view: "organization" },
  ];

  it.each(routes)("round-trips $section route", route => {
    expect(parseConsoleRoute(formatConsoleRoute(route))).toEqual(route);
  });

  it("accepts legacy top-level hashes and emits canonical child hashes", () => {
    expect(parseConsoleRoute("#/runs")).toEqual({
      section: "runs",
      view: "workbench",
    });
    expect(parseConsoleRoute("#/system")).toEqual({
      section: "system",
      view: "config",
    });
    expect(formatConsoleRoute(parseConsoleRoute("#/runs"))).toBe(
      "#/runs/workbench"
    );
  });

  it.each([
    "",
    "#/unknown",
    "#/flows/project/short",
    "#/flows/workflow/workflow_1234/delete",
    "#/flows/workflow/bad%2Fid/editor",
    "#/runs/monitor/workflow_1234/bad%2Frun",
    "#/runs/dashboard/project/bad%2Fid",
    "#/runs/dashboard/system/extra",
    "#/runs/workbench/task/short",
    "#/runs/workbench/instance/short",
    "#/runs/workbench/instance/run_12345678/task/bad%2Ftask",
    "#/runs/workbench/instance/run_12345678/task",
    "#/system/identity/extra",
    "#/system/identity/roles/delete",
    "#/system/identity/%2Faudit",
    "#/system/organization/extra",
    "#/system/agents/extra",
  ])("falls back for malformed or unsupported route %s", hash => {
    expect(parseConsoleRoute(hash)).toEqual({
      section: "flows",
      view: "center",
    });
  });
});
