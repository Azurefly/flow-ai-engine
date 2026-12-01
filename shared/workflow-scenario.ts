import { z } from "zod";

const nodeId = z.string().min(1).max(120);
const count = z.number().int().min(0).max(100000);
export const scenarioTerminalStatus = z.enum(["success", "failed", "cancelled", "terminated"]);
const scalar = z.union([z.string().max(1000), z.number(), z.boolean(), z.null()]);

export const workflowScenarioAssertionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("runStatus"), status: scenarioTerminalStatus }),
  z.object({ kind: z.literal("nodeVisits"), nodeId, count }),
  z.object({
    kind: z.literal("taskCount"), nodeId, count,
    userId: z.number().int().positive().optional(),
    status: z.enum(["pending", "claimed", "completed", "cancelled"]).optional(),
  }),
  z.object({
    kind: z.literal("dataRowCount"), count,
    where: z.record(z.string().min(1).max(120), scalar).refine(
      values => Object.keys(values).length <= 6,
      "最多可比较 6 个结果字段。",
    ),
  }),
  z.object({ kind: z.literal("failedNode"), nodeId }),
]);

export type WorkflowScenarioAssertion = z.infer<typeof workflowScenarioAssertionSchema>;
export type WorkflowScenarioAssertionResult = {
  assertion: WorkflowScenarioAssertion;
  passed: boolean;
  actual: string | number | boolean;
};

export const workflowScenarioSaveSchema = z.object({
  workflowId: z.string().min(8).max(64),
  scenarioId: z.string().uuid().toLowerCase().optional(),
  expectedRevision: z.number().int().positive().optional(),
  name: z.string().trim().min(1).max(120),
  input: z.record(z.string().min(1).max(120), z.json()).refine(
    value => JSON.stringify(value).length <= 32000,
    "场景输入过长，请缩小样例。",
  ),
  assertions: z.array(workflowScenarioAssertionSchema).min(1).max(20).refine(
    values => values.filter(value => value.kind === "runStatus").length === 1,
    "请为场景设置一项预期运行终态。",
  ),
}).refine(value => Boolean(value.scenarioId) === Boolean(value.expectedRevision), {
  message: "修改场景时须提供所读版本。",
});

export const workflowScenarioStartSchema = z.object({
  workflowId: z.string().min(8).max(64),
  scenarioId: z.string().uuid().toLowerCase(),
  expectedRevision: z.number().int().positive(),
  expectedDefinitionVersion: z.number().int().positive(),
  requestId: z.string().uuid().toLowerCase(),
});

export type WorkflowScenarioFacts = {
  status: string;
  nodeVisits: Record<string, number>;
  tasks: { id: string; nodeId: string; userId: number | null; status: string }[];
  rows: Record<string, unknown>[];
  failedNodeIds: string[];
  totalRows?: number;
  dataEvidenceError?: string;
};
