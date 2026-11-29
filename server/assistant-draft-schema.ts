import { z } from "zod";
import { maxDataflowReadRows } from "../shared/dataflow-read-limit";
import { getAllowedFlowNodeTypes } from "../shared/flow-profile-contract";
import type { FlowType } from "../shared/workflow-node-contract";

export const draftText = (limit: number) => z.string().trim().min(1).max(limit);
export const draftProjectId = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);
const nodeId = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,39}$/);
const base = { id: nodeId, name: draftText(80) };
const field = draftText(160);
const fields = z.array(field).min(1).max(32);
const scalar = z.union([z.number(), draftText(240), z.boolean()]);
const code = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}$/);
const operator = z.enum([
  "equals",
  "notEquals",
  "greaterThan",
  "lessThan",
  "contains",
]);
const filterOperator = z.enum([
  "equals",
  "notEquals",
  "greaterThan",
  "lessThan",
  "contains",
  "exists",
]);
export const operatorLabels = {
  equals: "等于",
  notEquals: "不等于",
  greaterThan: "大于",
  lessThan: "小于",
  contains: "包含",
  exists: "有值",
};
export const assigneeLabels = {
  initiator: "发起人",
  initiator_manager: "发起人的直属主管",
  department_manager: "发起人所在部门的负责人",
  role: "权限角色",
};
const formFields = z
  .array(
    z.strictObject({
      key: code,
      label: field,
      type: z.enum(["text", "textarea", "email", "date", "number", "boolean"]),
      required: z.boolean().optional(),
    })
  )
  .max(32);
// Only authored settings are accepted here. Resolved plans, credentials and runtime snapshots
// are supplied by the domain services, never copied from a model response.
export const nativeDraftFields = {
  transform: ["mappings"],
  router: ["routes", "defaultRoute"],
  rest: ["endpointRef", "path"],
  method: ["endpointRef", "path"],
  http: ["endpointRef", "path"],
  llm: ["model", "prompt", "outputSchema", "failureHandle"],
  sql: ["datasourceId", "statement", "parameters", "maxRows"],
  edit_sql: ["datasourceId", "statement", "parameters", "maxRows"],
} as const;
const nativeTypes = Object.keys(nativeDraftFields) as [
  keyof typeof nativeDraftFields,
  ...(keyof typeof nativeDraftFields)[],
];
const asset = {
  asset: field.describe("本项目资产的全名或真实 ID"),
  versionId: draftProjectId.optional(),
  limit: z.number().int().min(1).max(maxDataflowReadRows).optional(),
};
const graphNode = z.discriminatedUnion("type", [
  z.strictObject({ ...base, type: z.enum(["start", "end", "state"]) }),
  z.strictObject({ ...base, type: z.literal("parallel"), joinId: nodeId }),
  z.strictObject({ ...base, type: z.literal("merge"), forkId: nodeId }),
  z.strictObject({
    ...base,
    type: z.literal("operate"),
    assignee: z.enum([
      "initiator",
      "initiator_manager",
      "department_manager",
      "role",
    ]),
    role: draftText(100).optional(),
    instruction: draftText(300).optional(),
    formFields: formFields.optional(),
    approvalMode: z.enum(["single", "any", "all", "sequential"]).optional(),
    assigneeFallback: z
      .enum(["error", "initiator"])
      .optional()
      .describe("仅在用户明确允许时回退给发起人"),
    outcomes: z
      .array(
        z.strictObject({
          code,
          label: field,
          decision: z.enum(["approved", "rejected", "abstained"]).optional(),
          requireComment: z.boolean().optional(),
        })
      )
      .min(1)
      .max(16)
      .optional(),
  }),
  z.strictObject({
    ...base,
    type: z.literal("condition"),
    field: z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/),
    operator,
    value: scalar,
  }),
  z.strictObject({
    ...base,
    type: z.literal("milestone"),
    category: z
      .enum(["business", "integration", "quality", "custom"])
      .optional(),
  }),
  z.strictObject({ ...base, type: z.literal("form"), formFields }),
  z.strictObject({
    ...base,
    type: z.literal("wait"),
    durationSeconds: z.number().int().min(1).max(2592000),
  }),
  z.strictObject({
    ...base,
    type: z.literal("message_catch"),
    messageName: field,
    correlationKey: field,
  }),
  z.strictObject({
    ...base,
    type: z.literal("subflow"),
    childWorkflow: field.describe("本项目已发布流程的全名或 ID，持久调用"),
    childVersion: z.number().int().positive().optional(),
  }),
  z.strictObject({ ...base, type: z.enum(["source", "table"]), ...asset }),
  z.strictObject({
    ...base,
    type: z.literal("filter"),
    field,
    operator: filterOperator.optional(),
    value: scalar.optional(),
    keepExactCase: z
      .boolean()
      .optional()
      .describe("仅在客户明确要求保留与样本不同的大小写时使用"),
    match: z.enum(["all", "any"]).optional(),
    additionalConditions: z
      .array(
        z.strictObject({
          field,
          operator: filterOperator,
          value: scalar.optional(),
        })
      )
      .max(31)
      .optional(),
  }),
  z.strictObject({ ...base, type: z.literal("map"), columns: fields }),
  z.strictObject({
    ...base,
    type: z.literal("project"),
    projections: z
      .array(z.strictObject({ source: field, target: field }))
      .min(1)
      .max(32),
  }),
  z.strictObject({
    ...base,
    type: z.literal("derive"),
    derivedFields: z
      .array(
        z.strictObject({
          name: field,
          expression: field.optional(),
          formula: z
            .strictObject({
              operation: z.enum([
                "multiply",
                "divide",
                "add",
                "subtract",
                "concat",
              ]),
              leftField: field,
              rightField: field,
            })
            .optional(),
        })
      )
      .min(1)
      .max(32),
  }),
  z.strictObject({
    ...base,
    type: z.literal("join"),
    leftFrom: nodeId,
    rightFrom: nodeId,
    leftKeys: fields,
    rightKeys: fields,
    joinType: z.enum(["inner", "left"]).optional(),
    rightPrefix: field.optional(),
  }),
  z.strictObject({
    ...base,
    type: z.literal("union"),
    mode: z.enum(["all", "distinct"]).optional(),
  }),
  z.strictObject({ ...base, type: z.literal("deduplicate"), keys: fields }),
  z.strictObject({
    ...base,
    type: z.literal("sort"),
    sortBy: z
      .array(z.strictObject({ field, direction: z.enum(["asc", "desc"]) }))
      .min(1)
      .max(16),
  }),
  z.strictObject({
    ...base,
    type: z.literal("quality_gate"),
    minRows: z.number().int().min(0).max(1000000).optional(),
    maxNullRate: z.number().min(0).max(1).optional(),
  }),
  z.strictObject({
    ...base,
    type: z.literal("udf"),
    udfId: draftProjectId,
    inputField: field,
    outputField: field,
  }),
  z.strictObject({
    ...base,
    type: z.literal("aggregate"),
    groupBy: z.array(field).max(16),
    metrics: z
      .array(
        z.strictObject({
          name: field,
          operation: z.enum(["count", "sum", "min", "max", "avg"]),
          field: field.optional(),
        })
      )
      .min(1)
      .max(16),
  }),
  z.strictObject({
    ...base,
    type: z.enum(["output", "sink"]),
    outputName: field,
  }),
  z.strictObject({
    ...base,
    type: z.enum(nativeTypes),
    config: z.record(z.string(), z.unknown()).describe(
      Object.entries(nativeDraftFields)
        .map(([type, keys]) => type + ": " + keys.join(", "))
        .join(". ")
    ),
  }),
]);
const edge = z.strictObject({
  from: nodeId,
  to: nodeId,
  branch: code.optional(),
  loopMaxIterations: z
    .number()
    .int()
    .min(1)
    .max(1000)
    .optional()
    .describe("仅标记需要有界返回的回边"),
});
export const workflowInput = z.strictObject({
  projectId: draftProjectId.optional(),
  projectName: field.optional(),
  name: field,
  description: draftText(1200).optional(),
  flowType: z.enum(["control", "state", "data"]),
  nodes: z.array(graphNode).min(2).max(32),
  edges: z.array(edge).min(1).max(60),
});
export type WorkflowInput = z.infer<typeof workflowInput>;
// Providers receive a flat node schema; the server always parses the strict node union.
export function workflowModelSchema(flow?: FlowType) {
  const allowed =
    flow &&
    new Set<string>([
      ...getAllowedFlowNodeTypes(flow),
      ...(flow === "data" ? [] : ["parallel", "merge"]),
    ]);
  const types: string[] = [];
  const nodeFields: string[] = [];
  const shapes = graphNode.options.filter(({ shape }) => {
    const choices =
      shape.type instanceof z.ZodEnum ? shape.type.options : [shape.type.value];
    const included = choices.filter(type => !allowed || allowed.has(type));
    types.push(...included);
    if (flow && included.length) {
      const keys = Object.keys(shape).filter(
        key => key !== "type" && !(key in base)
      );
      nodeFields.push(
        included.join("/") + "：" + (keys.join(", ") || "仅公共字段")
      );
    }
    return included.length > 0;
  });
  const node = z
    .strictObject(
      Object.assign(
        {},
        ...shapes.map(variant => variant.shape)
      ) as z.ZodRawShape
    )
    .partial()
    .extend({ ...base, type: z.enum(types as [string, ...string[]]) });
  return workflowInput.extend({
    flowType: flow ? z.literal(flow) : workflowInput.shape.flowType,
    nodes: z
      .array(
        flow
          ? node.describe(
              "公共字段为 id、type、name。按节点类型填写其余字段。\n" +
                nodeFields.join("\n")
            )
          : node
      )
      .min(2)
      .max(32),
  });
}
