import { TRPCError } from "@trpc/server";
import type { RowDataPacket } from "mysql2/promise";
import {
  type WorkflowInput,
  assigneeLabels as assignees,
  operatorLabels as operators,
  nativeDraftFields,
} from "./assistant-draft-schema";
import { getSharedPool } from "./db";
import { listDataResourceOptions } from "./p2-service";
import type { ProjectUser } from "./project-service";
import {
  analyzeWorkflowDefinition,
  type WorkflowDefinition,
  type WorkflowNode,
} from "./workflow-compiler";
import { dataflowResourceDiagnostics } from "./dataflow-resource-readiness";
import { readOperateOutcomes } from "../shared/workflow-node-contract";
import { normalizeReferenceRouterConfig } from "../shared/reference-router-config";
import {
  assertDurableAdmission,
  bindDurableCalls,
} from "./durable-subflow-binding";
import { listWorkflows } from "./workflow-service";
import { inspectRunParticipants } from "./workflow-run-readiness";
import { inspectWorkflowServiceConfiguration } from "./workflow-service-readiness";

function bad(message: string): never {
  throw new TRPCError({ code: "BAD_REQUEST", message });
}

async function findRole(name: string) {
  const [roles] = await getSharedPool().query<RowDataPacket[]>(
    "SELECT code,name FROM iam_role WHERE code=? OR name=? LIMIT 2",
    [name, name]
  );
  if (roles.length !== 1)
    bad(
      `无法唯一匹配审批角色“${name}”，请提供系统中已有角色的准确名称或代号。`
    );
  return { name: String(roles[0].name), code: String(roles[0].code) };
}

async function checkInlineFilterValues(
  projectId: string,
  input: WorkflowInput,
  definition: WorkflowDefinition
) {
  const checks: Array<{
    assetId: string;
    name: string;
    field: string;
    value: string;
    keep: boolean;
  }> = [];
  for (const node of input.nodes) {
    if (node.type !== "filter") continue;
    let upstream = definition.nodes.find(candidate => candidate.id === node.id);
    const seen = new Set<string>();
    while (
      upstream &&
      ["filter", "deduplicate", "sort", "quality_gate"].includes(upstream.type)
    ) {
      if (seen.has(upstream.id)) break;
      seen.add(upstream.id);
      const parentEdges = definition.edges.filter(
        edge => edge.targetNodeId === upstream!.id
      );
      upstream =
        parentEdges.length === 1
          ? definition.nodes.find(
              candidate => candidate.id === parentEdges[0].sourceNodeId
            )
          : undefined;
    }
    if (
      !upstream ||
      !["source", "table"].includes(upstream.type) ||
      upstream.config.connectorVersionId
    )
      continue;
    for (const condition of [node, ...(node.additionalConditions ?? [])]) {
      if (
        (condition.operator ?? "equals") === "equals" &&
        typeof condition.value === "string"
      )
        checks.push({
          assetId: String(upstream.config.assetId),
          name: node.name,
          field: condition.field,
          value: condition.value,
          keep: node.keepExactCase === true,
        });
    }
  }
  if (!checks.length) return [];
  const [assets] = await getSharedPool().query<RowDataPacket[]>(
    "SELECT a.id,a.sampleJson FROM data_asset a LEFT JOIN data_source s ON s.id=a.sourceId AND s.projectId=a.projectId " +
      "WHERE a.projectId=? AND a.status='active' AND (a.sourceId IS NULL OR s.sourceType='inline') AND a.id IN (?)",
    [projectId, Array.from(new Set(checks.map(check => check.assetId)))]
  );
  const samples = new Map(
    assets.map(asset => [
      String(asset.id),
      typeof asset.sampleJson === "string"
        ? JSON.parse(asset.sampleJson)
        : asset.sampleJson,
    ])
  );
  const notes: string[] = [];
  for (const check of checks) {
    const rows = samples.get(check.assetId);
    if (!Array.isArray(rows)) continue;
    const values = rows.map(row => row?.[check.field]);
    if (values.includes(check.value)) continue;
    const actual = values.find(
      value =>
        typeof value === "string" &&
        value.toLowerCase() === check.value.toLowerCase()
    );
    if (!actual) continue;
    const message = `“${check.name}”的内联样本字段 ${check.field} 含“${actual}”，没有“${check.value}”。`;
    if (!check.keep)
      bad(
        message +
          "请按实际大小写修正；客户明确要求区分该值时可设置 keepExactCase。"
      );
    notes.push(message);
  }
  return notes;
}

/** Position the graph in dependency order; parallel branches occupy separate rows. */
function layout(nodes: WorkflowNode[], edges: WorkflowDefinition["edges"]) {
  const incoming = new Map(nodes.map(node => [node.id, 0]));
  const levels = new Map<string, number>();
  const rows = new Map<number, number>();
  const forward = edges.filter(edge => !edge.loop);
  for (const edge of forward)
    incoming.set(edge.targetNodeId, (incoming.get(edge.targetNodeId) ?? 0) + 1);
  const ready = nodes.filter(node => !incoming.get(node.id));
  const byId = new Map(nodes.map(node => [node.id, node]));
  for (const node of ready) {
    const level = levels.get(node.id) ?? 0;
    const row = rows.get(level) ?? 0;
    node.position = { x: level * 280, y: row * 190 };
    rows.set(level, row + 1);
    for (const next of forward.filter(edge => edge.sourceNodeId === node.id)) {
      const target = byId.get(next.targetNodeId);
      if (!target) continue;
      levels.set(target.id, Math.max(level + 1, levels.get(target.id) ?? 0));
      incoming.set(target.id, incoming.get(target.id)! - 1);
      if (!incoming.get(target.id)) ready.push(target);
    }
  }
}

export async function buildDraft(
  actor: ProjectUser,
  targetId: string,
  input: WorkflowInput
) {
  const nodes: WorkflowNode[] = [];
  const details: string[] = [];
  const roles = new Map<string, Awaited<ReturnType<typeof findRole>>>();
  const resources =
    input.flowType === "data" &&
    input.nodes.some(node => node.type === "source" || node.type === "table")
      ? await listDataResourceOptions(actor, targetId, {
          includeAssetMetadata: true,
        })
      : null;
  for (const node of input.nodes) {
    const config: Record<string, unknown> = {};
    let description = node.name;
    if (node.type === "parallel") {
      const targets = input.edges
        .filter(edge => edge.from === node.id)
        .map(edge => edge.to);
      if (targets.length < 2 || new Set(targets).size !== targets.length)
        bad("并行路由至少需要两个不同分支。");
      const join = input.nodes.find(candidate => candidate.id === node.joinId);
      if (join?.type !== "merge" || join.forkId !== node.id)
        bad("并行路由与汇合节点需要相互绑定。");
      Object.assign(config, {
        nodeDh: node.id,
        jdmc: node.name,
        broadcast: true,
        parallelJoinNodeId: join.id,
        defaultRoute: targets[targets.length - 1],
        routes: targets.map((id, i) => ({
          handle: id,
          name: input.nodes.find(n => n.id === id)?.name ?? id,
          targetNodeId: id,
          conditions: [],
          priority: targets.length - i,
        })),
      });
      description += " · 并行启动 " + targets.length + " 个分支";
    } else if (node.type === "merge") {
      const fork = input.nodes.find(candidate => candidate.id === node.forkId);
      if (fork?.type !== "parallel" || fork.joinId !== node.id)
        bad("汇合节点需要引用对应的并行路由。");
      Object.assign(config, {
        nodeDh: node.id,
        jdmc: node.name,
        parallelForNodeId: fork.id,
      });
      if (input.flowType === "state")
        Object.assign(config, { stateType: "business", flowStatus: node.name });
      description += " · 等待全部并行分支汇合";
    } else if (node.type === "operate") {
      Object.assign(config, {
        nodeDh: node.id,
        czmc: node.name,
        assigneeMode: node.assignee,
        assigneeFallback: node.assigneeFallback ?? "error",
        instruction: node.instruction ?? node.name,
      });
      let assignee: string = assignees[node.assignee];
      if (node.assignee === "role") {
        if (!node.role) bad(`请补充“${node.name}”的处理角色。`);
        const role = roles.get(node.role) ?? (await findRole(node.role));
        roles.set(node.role, role);
        config.assigneeRoleCode = role.code;
        assignee = `${role.name}（${role.code}）`;
      } else if (node.role)
        bad(`“${node.name}”指定角色时须选择 role 处理方式。`);
      if (node.approvalMode) {
        const signForFlag = {
          single: "single",
          any: "orSignFor",
          all: "andSignFor",
          sequential: "sequentialSignFor",
        }[node.approvalMode];
        config.operateAttributeMap = {
          signForFlag,
          andSignForAttribute: { passPercent: 1 },
        };
      }
      if (node.formFields) config.formSchema = { fields: node.formFields };
      if (node.outcomes) {
        config.outcomeMode = "explicit";
        config.outcomes = node.outcomes.map(item => ({
          ...item,
          sourceHandle: item.code,
        }));
      } else if (
        input.edges.some(
          edge =>
            edge.from === node.id &&
            (edge.branch === "approved" || edge.branch === "rejected")
        )
      ) {
        config.outcomeMode = "explicit";
        config.outcomes = [
          {
            code: "approved",
            label: "同意",
            sourceHandle: "approved",
            decision: "approved",
          },
          {
            code: "rejected",
            label: "拒绝",
            sourceHandle: "rejected",
            decision: "rejected",
            requireComment: true,
          },
        ];
      } else config.outcomeMode = "legacy_cancel";
      description +=
        ` · 办理人：${assignee}` +
        (node.instruction ? ` · ${node.instruction}` : "");
      if (node.assigneeFallback === "initiator")
        description += " · 无人时交发起人办理";
    } else if (node.type === "condition" || node.type === "filter") {
      const operation = node.operator ?? "equals";
      if (operation !== "exists" && node.value === undefined)
        bad(`请提供“${node.name}”的比较值。`);
      if (node.type === "filter") {
        if (
          node.additionalConditions?.some(
            condition =>
              condition.operator !== "exists" && condition.value === undefined
          )
        )
          bad(`请提供“${node.name}”附加条件的比较值。`);
        if (node.match) config.match = node.match;
        if (node.additionalConditions)
          config.additionalConditions = node.additionalConditions;
      }
      if (
        ["greaterThan", "lessThan"].includes(operation) &&
        typeof node.value !== "number"
      )
        bad(`“${node.name}”的数值条件必须提供数字。`);
      if (operation === "contains" && typeof node.value !== "string")
        bad(`“${node.name}”的包含条件必须提供文字。`);
      Object.assign(
        config,
        node.type === "condition"
          ? {
              left: "{{input." + node.field + "}}",
              operator: operation,
              right: node.value,
            }
          : {
              filterField: node.field,
              operator: operation,
              filterValue: node.value,
            }
      );
      description += ` · 输入 ${node.field} ${operators[operation]} ${node.value}`;
    } else if (node.type === "state") {
      Object.assign(config, {
        nodeDh: node.id,
        jdmc: node.name,
        flowStatus: node.name,
        stateType:
          input.edges.some(edge => edge.from === node.id) &&
          input.edges
            .filter(edge => edge.from === node.id)
            .every(edge =>
              input.nodes.some(
                target => target.id === edge.to && target.type === "end"
              )
            )
            ? "terminal"
            : "business",
      });
    } else if (node.type === "source" || node.type === "table") {
      if (!resources) bad("资源节点只能用于数据流程。");
      const named = resources.assets.filter(asset => asset.name === node.asset);
      const asset =
        resources.assets.find(asset => asset.value === node.asset) ??
        (named.length === 1 ? named[0] : undefined);
      if (!asset) {
        if (named.length > 1)
          bad(
            `当前项目有多个同名数据资产“${node.asset}”，请提供准确的资产 ID。`
          );
        bad(
          `当前项目找不到数据资产“${node.asset}”，请提供已有资产的全名或 ID。`
        );
      }
      const assetName = asset.name ?? node.asset;
      if (asset.disabled) bad(`项目数据资产“${assetName}”暂不可读取。`);
      const versions = resources.connectorVersions.filter(
        version =>
          version.assetId === asset.value &&
          version.kind !== "receipt_write" &&
          version.enabled
      );
      const pinned = node.versionId
        ? versions.find(version => version.id === node.versionId)
        : !asset.nativeReadable && versions.length === 1
          ? versions[0]
          : undefined;
      if (node.versionId && !pinned)
        bad(`数据资产“${assetName}”没有该可读版本。`);
      if (!asset.nativeReadable && versions.length > 1 && !pinned)
        bad(
          `数据资产“${assetName}”有多个可读版本，请指定版本 ${versions
            .slice(0, 5)
            .map(version => `${version.label}（${version.id}）`)
            .join("、")}。`
        );
      Object.assign(config, {
        assetId: asset.value,
        limit: node.limit ?? 200,
        ...(pinned ? { connectorVersionId: pinned.id } : {}),
      });
      description +=
        ` · 数据资产 ${assetName}` + (pinned ? ` · 版本 ${pinned.label}` : "");
    } else if (node.type === "map") {
      config.columns = node.columns;
      description += ` · 保留 ${node.columns.join("、")}`;
    } else if (node.type === "aggregate") {
      Object.assign(config, { groupBy: node.groupBy, metrics: node.metrics });
      description += ` · 指标 ${node.metrics.map(metric => metric.name).join("、")}`;
    } else if (node.type === "output" || node.type === "sink") {
      config.outputName = node.outputName;
      description += ` · 结果集 ${node.outputName}`;
    } else if (node.type === "subflow") {
      const matches = await listWorkflows(actor, {
        projectId: targetId,
        search: node.childWorkflow,
        callableOnly: true,
        summaryOnly: true,
        limit: 51,
        offset: 0,
      });
      const exact = matches.filter(row => row.name === node.childWorkflow);
      const child =
        matches.find(row => row.id === node.childWorkflow) ??
        (matches.length < 51 && exact.length === 1 ? exact[0] : undefined);
      if (!child)
        bad(
          `请为“${node.name}”选择本项目唯一可调用的已发布子流程，全名或 ID：${node.childWorkflow}。`
        );
      Object.assign(config, {
        subflowId: child.id,
        executionMode: "durable_child",
        childVersion: node.childVersion ?? child.definitionVersion,
      });
      description += ` · 持久调用 ${child.name} v${config.childVersion}`;
    } else if (node.type === "milestone") {
      Object.assign(config, {
        milestoneCode: node.id,
        displayName: node.name,
        category: node.category ?? "business",
      });
    } else if (node.type === "form") {
      config.fields = node.formFields;
    } else if (node.type === "wait") {
      config.durationSeconds = node.durationSeconds;
    } else if (node.type === "message_catch") {
      Object.assign(config, {
        messageName: node.messageName,
        correlationKey: node.correlationKey,
      });
    } else if (node.type === "project") {
      config.fields = node.projections;
    } else if (node.type === "derive") {
      config.fields = node.derivedFields;
    } else if (node.type === "join") {
      Object.assign(config, {
        leftInputNodeId: node.leftFrom,
        rightInputNodeId: node.rightFrom,
        leftKeys: node.leftKeys,
        rightKeys: node.rightKeys,
        kind: node.joinType ?? "inner",
        rightPrefix: node.rightPrefix ?? "right_",
      });
    } else if (node.type === "union") {
      config.mode = node.mode ?? "all";
    } else if (node.type === "sort") {
      config.fields = node.sortBy;
    } else if (node.type === "deduplicate") {
      config.keys = node.keys;
    } else if (node.type === "quality_gate") {
      Object.assign(config, {
        minRows: node.minRows ?? 1,
        maxNullRate: node.maxNullRate ?? 1,
      });
    } else if (node.type === "udf") {
      Object.assign(config, {
        udfId: node.udfId,
        inputField: node.inputField,
        outputField: node.outputField,
      });
    } else if ("config" in node) {
      const allowed: readonly string[] = nativeDraftFields[node.type];
      for (const key of Object.keys(node.config)) {
        if (!allowed.includes(key))
          bad(
            `节点“${node.name}”不支持配置 ${key}。可用字段：${allowed.join("、")}。`
          );
      }
      if (
        node.type === "rest" ||
        node.type === "http" ||
        node.type === "method"
      ) {
        const { endpointRef, path } = node.config;
        if (
          typeof endpointRef !== "string" ||
          !endpointRef ||
          typeof path !== "string" ||
          !/^\/(?!\/)/.test(path) ||
          path.includes("\\")
        )
          bad("服务节点须使用已登记的端点及站内相对路径。");
        Object.assign(config, {
          endpointRef,
          ...(node.type === "http"
            ? { method: "GET", url: path }
            : {
                restType: "GET",
                restApi: path,
                method: "GET",
                nodeDh: node.id,
                restmc: node.name,
              }),
        });
      } else {
        Object.assign(config, node.config);
      }
    }
    nodes.push({
      id: node.id,
      name: node.name,
      type:
        node.type === "parallel"
          ? "router"
          : node.type === "merge"
            ? input.flowType === "state"
              ? "state"
              : "transform"
            : node.type,
      position: { x: 0, y: 0 },
      config,
    });
    details.push(description);
  }
  const byId = new Map(nodes.map(node => [node.id, node]));
  const branchNames: Record<string, string> = {
    true: "成立",
    false: "不成立",
    approved: "同意",
    rejected: "拒绝",
  };
  const graphEdges = [...input.edges];
  for (const node of input.nodes) {
    if (node.type !== "join") continue;
    for (const from of [node.leftFrom, node.rightFrom]) {
      if (!graphEdges.some(edge => edge.from === from && edge.to === node.id))
        graphEdges.push({ from, to: node.id });
    }
  }
  if (graphEdges.length > 60) bad("补齐关联输入后最多支持 60 条连线。");
  const edges = graphEdges.map((edge, index) => {
    const from = byId.get(edge.from);
    const to = byId.get(edge.to);
    if (!from || !to) bad("连线指向不存在的节点。");
    const outcomes = readOperateOutcomes(from.config);
    const allowedBranch =
      from.type === "condition"
        ? ["true", "false"]
        : from.type === "operate"
          ? outcomes.map(item => item.sourceHandle)
          : from.type === "router"
            ? normalizeReferenceRouterConfig(from.config).rules.map(
                item => item.handle
              )
            : from.type === "llm"
              ? ["default", String(from.config.failureHandle || "")]
              : [];
    if (edge.branch && !allowedBranch.includes(edge.branch))
      bad(`“${from.name}”不支持该连线分支。`);
    details.push(
      `${from.name}${edge.branch ? "（" + (outcomes.find(item => item.sourceHandle === edge.branch)?.label ?? branchNames[edge.branch] ?? edge.branch) + "）" : ""} → ${to.name}` +
        (edge.loopMaxIterations
          ? ` · 最多返回 ${edge.loopMaxIterations} 次`
          : "")
    );
    return {
      id: "edge-" + (index + 1),
      sourceNodeId: from.id,
      targetNodeId: to.id,
      ...(edge.loopMaxIterations
        ? { loop: { maxIterations: edge.loopMaxIterations } }
        : {}),
      ...(from.config.broadcast
        ? { sourceHandle: edge.to }
        : edge.branch
          ? { sourceHandle: edge.branch }
          : {}),
    };
  });
  layout(nodes, edges);
  let definition: WorkflowDefinition = {
    schemaVersion: 1,
    nodes,
    edges,
    viewport: { x: 0, y: 0, zoom: 0.85 },
    settings: {},
  };
  const result = analyzeWorkflowDefinition(definition, {
    flowType: input.flowType,
    executable: true,
  });
  if (!result.ok)
    bad(
      result.diagnostics
        .slice(0, 6)
        .map(
          item =>
            `${item.code}（${item.location.nodeId ?? item.location.edgeId ?? "画布"}）：${item.message}`
        )
        .join("；")
    );
  if (input.flowType === "data") {
    const diagnostics = await dataflowResourceDiagnostics(
      getSharedPool(),
      targetId,
      definition
    );
    if (diagnostics.length)
      bad(
        diagnostics
          .slice(0, 6)
          .map(item => item.message)
          .join("；")
      );
    details.push(
      ...(await checkInlineFilterValues(targetId, input, definition))
    );
  }
  if (nodes.some(node => node.type === "subflow")) {
    assertDurableAdmission(definition);
    definition = await bindDurableCalls(definition, "", actor.id);
  }
  if (nodes.some(node => node.type === "operate")) {
    // A new workflow has no workflow-specific grants yet. Check system/organization grants
    // in the same resolver as a real run, with the requesting actor as the preview initiator.
    const participants = await inspectRunParticipants(
      "",
      definition,
      actor.id,
      {},
      true
    );
    if (participants.diagnostics.length)
      bad(
        participants.diagnostics
          .map(item => item.code + "：" + item.message)
          .join("；")
      );
    details.push(
      ...participants.checks.map(check => `${check.name} · ${check.message}`)
    );
  }
  const services = await inspectWorkflowServiceConfiguration(
    targetId,
    definition
  );
  if (services.length) bad(services.map(item => item.message).join("；"));
  return { definition, details };
}
