import { TRPCError } from "@trpc/server";
import { buildDraft } from "./assistant-draft";
import { draftText as text, workflowInput, workflowModelSchema, type WorkflowInput } from "./assistant-draft-schema";
import type { FlowType } from "../shared/workflow-node-contract";
import { z } from "zod";
import { formatConsoleRoute } from "../shared/console-route";
import { getFlowProfile } from "../shared/flow-profile-contract";
import { resourceRequestKeyPattern } from "../shared/resource-creation";
import type { Tool } from "./_core/llm";
import type { AssistantWorkContext } from "./assistant-workspace";
import { commitWorkspace, prepareWorkspace, scopedWorkspaceSchema, workspaceMutations, workspaceQueries, workspaceSchema, type WorkspaceInput, type WorkspaceScope } from "./assistant-workspace";
import {
  getP1SystemSettings,
  listWorkflowTasks,
  updateP1SystemSetting,
} from "./p1-service";
import {
  createProjectWorkflow,
  getProject,
  getProjectAccess,
  listProjectPage,
  type ProjectUser,
} from "./project-service";
import { mergeSystemSettingValue } from "./system-setting-config";
import {
  type WorkflowDefinition,
} from "./workflow-compiler";
import { listWorkflows } from "./workflow-service";

const taskQuery = z.strictObject({
  limit: z.number().int().min(1).max(20).optional(),
});
const workflowQuery = z.strictObject({
  search: z.string().trim().max(100).optional(),
  limit: z.number().int().min(1).max(20).optional(),
});
const watermarkInput = z.strictObject({
  enabled: z.boolean().optional(),
  text: z.string().trim().max(120).optional(),
});

function tool(name: string, description: string, schema: z.ZodObject): Tool {
  const { $schema, ...parameters } = z.toJSONSchema(schema);
  return { type: "function", function: { name, description, parameters } };
}
const draftParameters = new Map(
  (["state", "control", "data"] as const).map(flow => [flow, tool("createWorkflowDraft", "", workflowModelSchema(flow)).function.parameters])
);
export function scopeAssistantTool(definition: Tool, role: string, scope: WorkspaceScope, draftFlow?: FlowType): Tool {
  const { name, description } = definition.function;
  if (name === "createWorkflowDraft" && draftFlow)
    return { ...definition, function: { ...definition.function, parameters: draftParameters.get(draftFlow)! } };
  if (name !== "workspaceRead" && name !== "workspaceWrite") return definition;
  return tool(name, description ?? "", scopedWorkspaceSchema(name === "workspaceWrite", role, scope));
}
export const assistantToolDefinitions: Tool[] = [
  tool("workspaceRead", "查询业务项目、任务、仓库、数据资源和真实统计。先选 action，不确定参数时用 describe。保留统计下限和筛选条件，分页结果不可视为总数。", workspaceSchema(workspaceQueries)),
  tool("workspaceWrite", "根据客户明确请求准备一项工作台业务变更，先用查询工具确定对象和版本，再生成确认单。", workspaceSchema(workspaceMutations)),
  tool(
    "listMyTasks",
    "查询登录客户本人的待办；会话有项目时仅查该项目。",
    taskQuery
  ),
  tool(
    "listMyCompletedTasks",
    "查询登录客户本人已经办理完成的任务（我的已办），会话有项目时仅查该项目。每条结果含完成时间和任务详情入口。",
    taskQuery
  ),
  tool(
    "searchWorkflows",
    "搜索登录客户可见的流程，返回匹配的流程与详情入口。",
    workflowQuery
  ),
  tool(
    "createWorkflowDraft",
    "准备本项目的可确认草稿。保持客户指定的所有步骤。state/control 用 operate.outcomes 和 edge.branch 对应办理结果，退回的边写 loopMaxIterations。条件连 true 和 false。并行用 parallel.joinId 和 merge.forkId。subflow.childWorkflow 填本项目已发布流程全名或 ID，固定版本持久调用。data 用 source.asset 绑定真实资产。join 的 leftFrom/rightFrom 引用左右节点 ID，左右键分别填 leftKeys/rightKeys。project 用 projections，derive 用 derivedFields，sort 用 sortBy。服务节点只支持项目已登记端点的 GET 相对路径。调整时重发完整图。",
    workflowModelSchema()
  ),
  tool(
    "updateWatermark",
    "为管理员预览平台水印开关或文字修改。只提供用户要求修改的字段；确认后对全平台生效。",
    watermarkInput
  ),
];

type WatermarkInput = z.infer<typeof watermarkInput>;
type Preview = { title: string; summary: string; details: string[] };
export type AssistantToolProposal = Preview &
  (
    | { tool: "workspaceWrite"; payload: { input: WorkspaceInput; scope: WorkspaceScope } }
    | {
        tool: "createWorkflowDraft";
        payload: {
          input: WorkflowInput;
          projectId: string;
          definition: WorkflowDefinition;
        };
      }
    | {
        tool: "updateWatermark";
        payload: { input: WatermarkInput; expectedConfigToken: string };
      }
  );
type ToolLink = { label: string; href: string };
type PreparedTool =
  | { kind: "read"; message: string; result: unknown; links: ToolLink[] }
  | { kind: "proposal"; proposal: AssistantToolProposal };
type Context = WorkspaceScope;
function bad(message: string): never {
  throw new TRPCError({ code: "BAD_REQUEST", message });
}
function forbidden(message: string): never {
  throw new TRPCError({ code: "FORBIDDEN", message });
}
function parse<T>(schema: z.ZodType<T>, args: unknown): T {
  const result = schema.safeParse(args);
  if (!result.success)
    bad(
      "工具参数无效。" +
        result.error.issues
          .slice(0, 5)
          .map(issue => issue.path.join(".") + " " + issue.message)
          .join("；")
    );
  return result.data;
}
async function targetProject(
  actor: ProjectUser,
  input: WorkflowInput,
  context: Context
) {
  if (
    context.projectId &&
    input.projectId &&
    input.projectId !== context.projectId
  )
    bad("此对话绑定了其他业务项目，请在目标项目发起对话。");
  let id = context.projectId ?? input.projectId;
  if (!id) {
    if (!input.projectName)
      bad("请提供目标业务项目名称，或从目标项目打开助手。");
    const page = await listProjectPage(actor, {
      search: input.projectName,
      limit: 50,
    });
    const matches = page.items.filter(
      item => item.name === input.projectName || item.code === input.projectName
    );
    if (matches.length !== 1 || page.hasMore)
      bad("无法唯一确定有权访问的业务项目，请在目标项目打开助手。");
    id = String(matches[0].id);
  }
  const access = await getProjectAccess(actor, id);
  if (!access.permissions.has("project:workflow:create"))
    forbidden("当前账号无权在该项目创建流程。");
  const project = await getProject(actor, id);
  if (!project) forbidden("当前账号无法访问此项目。");
  if (
    input.projectName &&
    input.projectName !== project.name &&
    input.projectName !== project.code
  )
    bad("指定项目名称与当前业务项目不一致。");
  return { id, name: String(project.name) };
}

function watermarkPatch(input: WatermarkInput) {
  return {
    ...(input.enabled === undefined ? {} : { watermarkEnabled: input.enabled }),
    ...(input.text === undefined ? {} : { watermarkText: input.text }),
  };
}

export async function prepareAssistantTool(
  actor: ProjectUser,
  name: string,
  args: unknown,
  context: Context,
  request?: AssistantWorkContext
): Promise<PreparedTool> {
  if (name === "workspaceRead" || name === "workspaceWrite") {
    if (!request || request.user?.id !== actor.id) forbidden("当前账号无法执行该操作。");
    return prepareWorkspace(request, context, name === "workspaceWrite", args);
  }
  if (name === "listMyTasks" || name === "listMyCompletedTasks") {
    const input = parse(taskQuery, args);
    const completed = name === "listMyCompletedTasks";
    const rows = await listWorkflowTasks(actor, {
      view: completed ? "done" : "todo",
      projectId: context.projectId ?? undefined,
      summaryOnly: true,
      limit: input.limit ?? 10,
    });
    const result = rows.map(row => ({
      id: String(row.id),
      nodeName: String(row.nodeName),
      workflowId: String(row.workflowId),
      workflowName: String(row.workflowName),
      status: String(row.status),
      ...(completed ? { completedAt: row.completedAt ?? null } : { dueAt: row.dueAt ?? null }),
    }));
    const links = result.map(task => ({
      label: task.workflowName + " · " + task.nodeName + (completed ? " · 查看已办" : " · 打开待办"),
      href: formatConsoleRoute({
        section: "runs",
        view: "workbench",
        taskId: task.id,
      }),
    }));
    return { kind: "read", message: completed ? "已查询我的已办。" : "已查询我的待办。", result, links };
  }
  if (name === "searchWorkflows") {
    const input = parse(workflowQuery, args);
    const rows = await listWorkflows(actor, {
      search: input.search,
      projectId: context.projectId ?? undefined,
      summaryOnly: true,
      offset: 0,
      limit: input.limit ?? 10,
    });
    const result = rows.map(({ id, name, status, flowType }) => ({
      id,
      name,
      status,
      flowType,
    }));
    return {
      kind: "read",
      message: "已查询可见流程。",
      result,
      links: result.map(item => ({
        label: item.name,
        href: formatConsoleRoute({
          section: "flows",
          view: "detail",
          workflowId: item.id,
        }),
      })),
    };
  }
  if (name === "createWorkflowDraft") {
    const input = parse(workflowInput, args);
    const project = await targetProject(actor, input, context);
    const draft = await buildDraft(actor, project.id, input);
    return {
      kind: "proposal",
      proposal: {
        tool: name,
        title: `创建“${input.name}”草稿`,
        summary: `${project.name} · ${getFlowProfile(input.flowType).label} · ${draft.definition.nodes.length} 个节点，${draft.definition.edges.length} 条连线`,
        details: [
          ...(input.description ? [input.description] : []),
          ...draft.details,
        ],
        payload: { input, projectId: project.id, definition: draft.definition },
      },
    };
  }
  if (name === "updateWatermark") {
    if (actor.role !== "admin") forbidden("仅系统管理员可以修改平台水印。");
    const input = parse(watermarkInput, args);
    if (input.enabled === undefined && input.text === undefined)
      bad("请说明要调整的水印文字或开关。");
    const { general, configTokens } = await getP1SystemSettings();
    const next = mergeSystemSettingValue(
      "general",
      general,
      watermarkPatch(input)
    );
    return {
      kind: "proposal",
      proposal: {
        tool: name,
        title: "修改平台水印",
        summary: "作用范围为整个平台",
        details: [
          `水印开关：${general.watermarkEnabled ? "开启" : "关闭"} → ${next.watermarkEnabled ? "开启" : "关闭"}`,
          `水印文字：${general.watermarkText || "（空）"} → ${next.watermarkText || "（空）"}`,
        ],
        payload: { input, expectedConfigToken: configTokens.general },
      },
    };
  }
  bad("助手工具不存在。");
}

export async function commitAssistantTool(
  actor: ProjectUser,
  proposal: AssistantToolProposal,
  requestKey: string,
  request?: AssistantWorkContext
): Promise<{ message: string; workflowId?: string; projectId?: string; links?: ToolLink[] }> {
  if (proposal.tool === "workspaceWrite") {
    if (!request || request.user?.id !== actor.id) forbidden("当前账号无法执行业务操作。");
    return commitWorkspace(request, proposal.payload.scope, proposal.payload.input, requestKey);
  }
  if (proposal.tool === "createWorkflowDraft") {
    if (!resourceRequestKeyPattern.test(requestKey)) bad("草稿确认标识无效。");
    const { input, projectId, definition } = proposal.payload;
    const created = await createProjectWorkflow(actor, {
      projectId,
      requestKey,
      name: input.name,
      description: input.description,
      flowType: input.flowType,
      definition,
    });
    return {
      message: `已创建流程草稿“${created.name}”。`,
      workflowId: created.id,
      projectId,
    };
  }
  if (proposal.tool !== "updateWatermark") bad("待确认工具无效。");
  if (actor.role !== "admin") forbidden("仅系统管理员可以修改平台水印。");
  const receipt = await updateP1SystemSetting(
    actor,
    "general",
    watermarkPatch(proposal.payload.input),
    proposal.payload.expectedConfigToken,
    undefined,
    requestKey
  );
  return {
    message: receipt.replayed ? "此水印提案已确认并保存。" : "平台水印已保存。",
  };
}
