import { TRPCError } from "@trpc/server";
import { isDurableSubflow } from "../shared/durable-subflow";
import type { WorkflowDefinition } from "./workflow-compiler";

export const scenarioDataflowSource = "scenario_draft";
export const workflowScenarioJobNamespace = "workflow:scenario-start";
export const maxScenarioSampleRows = 200;
export const maxScenarioResultRows = 1_000;

type ScenarioNode = Pick<
  WorkflowDefinition["nodes"][number],
  "id" | "name" | "type" | "config"
>;

const localWorkflowNodes = new Set([
  "start",
  "end",
  "state",
  "milestone",
  "operate",
  "router",
  "condition",
  "form",
  "transform",
  "wait",
]);
const localDataflowNodes = new Set([
  "start",
  "source",
  "table",
  "filter",
  "map",
  "project",
  "derive",
  "join",
  "union",
  "aggregate",
  "deduplicate",
  "sort",
  "transform",
  "quality_gate",
  "sink",
  "end",
  "output",
]);

export function workflowScenarioProjectEnabled(
  projectId: string | null | undefined
) {
  const configured = process.env.FLOW_WORKFLOW_SCENARIO_PROJECT_ID?.trim();
  return Boolean(configured && projectId === configured);
}

export function assertWorkflowScenarioDraft(
  projectId: string,
  workflow: { projectId?: unknown; status?: unknown; archivedAt?: unknown }
) {
  if (
    !workflowScenarioProjectEnabled(projectId) ||
    workflow.projectId !== projectId
  )
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "场景试跑只能在配置的独立测试项目中执行。",
    });
  if (workflow.archivedAt || workflow.status !== "draft")
    throw new TRPCError({
      code: "CONFLICT",
      message: "场景试跑需要已保存的草稿。请在独立测试项目中建立草稿副本。",
    });
}

export function scenarioSourceAssetId(node: ScenarioNode) {
  return ["source", "table"].includes(node.type)
    ? String(node.config.assetId ?? "").trim()
    : "";
}

export function hasPinnedScenarioChild(node: ScenarioNode) {
  const { subflowId, childVersion, childPlanHash } = node.config;
  return isDurableSubflow(node) &&
    typeof subflowId === "string" && subflowId.trim().length > 0 &&
    typeof childVersion === "number" && Number.isSafeInteger(childVersion) && childVersion >= 1 &&
    typeof childPlanHash === "string" && /^[a-f0-9]{64}$/.test(childPlanHash);
}

export function assertWorkflowScenarioDefinitionSafe(
  definition: WorkflowDefinition,
  flowType: "state" | "control" | "data",
  options?: { allowDurableChildren?: boolean }
) {
  const allowed = flowType === "data" ? localDataflowNodes : localWorkflowNodes;
  if (definition.nodes.length > 100)
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "场景试跑最多支持 100 个节点。",
    });
  for (const node of definition.nodes) {
    if (flowType !== "data" && options?.allowDurableChildren && isDurableSubflow(node)) {
      if (!hasPinnedScenarioChild(node))
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `节点「${node.name || node.id}」需要固定子流程的发布版本与执行摘要。请重新选择版本并保存父流程。`,
        });
      continue;
    }
    const versionedSource =
      scenarioSourceAssetId(node) &&
      String(node.config.connectorVersionId ?? "").trim();
    const externalSink =
      node.type === "sink" &&
      (node.config.writeMode ?? "audit_only") !== "audit_only";
    if (!allowed.has(node.type) || versionedSource || externalSink)
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: `节点「${node.name || node.id}」无法在场景试跑中使用。请选择当前测试项目的本地节点及内联样本。`,
      });
  }
}

export function assertScenarioSampleRows(
  value: unknown
): asserts value is Record<string, unknown>[] | undefined {
  if (value === undefined) return;
  if (
    !Array.isArray(value) ||
    value.length > maxScenarioSampleRows ||
    value.some(row => !row || typeof row !== "object" || Array.isArray(row))
  )
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `试跑输入 rows 必须是对象数组，最多 ${maxScenarioSampleRows} 行。`,
    });
}
