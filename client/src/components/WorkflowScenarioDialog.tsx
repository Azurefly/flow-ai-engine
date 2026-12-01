import { useMemo, useRef, useState } from "react";
import { trpc } from "@/lib/trpc";
import { formatConsoleRoute } from "@shared/console-route";
import { newOperationUuid } from "@shared/resource-creation";
import { readRunInputRows, runInputRowsFromValue, type RunInputKind, type RunInputRow } from "@shared/run-input-editor";
import { appendMissingWorkflowInputs, workflowInputSuggestions } from "@shared/workflow-input-suggestions";
import type { WorkflowScenarioAssertion } from "@shared/workflow-scenario";
import { workflowScenarioFieldLimits, workflowScenarioOutputPathPattern } from "@shared/workflow-scenario-fields";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";
import { Textarea } from "./ui/textarea";

type AssertionKind = WorkflowScenarioAssertion["kind"];
type FlowKind = "state" | "control" | "data";
type NodeChoice = { id: string; name: string };
type TrialState = "pending" | "passed" | "failed";
type HistoryItem = {
  id: string;
  scenarioId: string;
  scenarioName: string;
  scenarioRevision: number;
  definitionVersion: number;
  status: TrialState;
  createdAt: Date;
};
type Attempt = {
  workflowId: string;
  scenarioId: string;
  expectedRevision: number;
  expectedDefinitionVersion: number;
  requestId: string;
};
type ExpectedKind = "text" | "number" | "boolean" | "null";
type AssertionDraft = {
  key: string;
  kind: AssertionKind;
  nodeId: string;
  count: string;
  userId: string;
  status: string;
  where: RunInputRow[];
  path: string;
  expectedKind: ExpectedKind;
  expectedValue: string;
  outcome: string;
};

const stateLabels = { pending: "等待结果", passed: "已通过", failed: "未通过" };
const runStatuses = {
  success: "执行成功", failed: "执行失败", cancelled: "已取消", terminated: "已终止",
};
const taskStatuses = { pending: "待领取", claimed: "已领取", completed: "已办结", cancelled: "已取消" };
const otherRunStatuses: Record<string, string> = {
  queued: "已排队", running: "运行中", waiting: "等待办理或事件", paused: "已暂停",
};
function displayRunStatus(status: string) {
  return runStatuses[status as keyof typeof runStatuses] ?? otherRunStatuses[status] ?? status;
}
const assertionLabels: Record<AssertionKind, string> = {
  runStatus: "运行终态", nodeVisits: "节点成功次数", taskCount: "符合条件的待办数",
  dataRowCount: "符合条件的结果行数", failedNode: "指定节点失败",
  outputEquals: "返回字段等于预期值", taskOutcome: "办理动作符合预期",
};
const selectClass = "h-9 min-w-0 rounded-md border border-input bg-card px-2 text-sm text-foreground";
const inputKinds: [RunInputKind, string][] = [
  ["auto", "自动"], ["text", "文本"], ["number", "数值"], ["boolean", "布尔"], ["json", "JSON"],
];
const expectedKinds: [ExpectedKind, string][] = [
  ["text", "文本"], ["number", "数值"], ["boolean", "布尔"], ["null", "空值（null）"],
];
const blankRow = (): RunInputRow => ({ key: "", value: "", kind: "auto" });

function newAssertion(assertion?: WorkflowScenarioAssertion): AssertionDraft {
  const expected = assertion?.kind === "outputEquals" ? assertion.expected : undefined;
  return {
    key: newOperationUuid(),
    kind: assertion?.kind ?? "runStatus",
    nodeId: assertion && "nodeId" in assertion ? assertion.nodeId : "",
    count: assertion && "count" in assertion ? String(assertion.count) : "1",
    userId: assertion?.kind === "taskCount" && assertion.userId !== undefined ? String(assertion.userId) : "",
    status: assertion?.kind === "runStatus" ? assertion.status
      : assertion?.kind === "taskCount" ? assertion.status ?? "" : "success",
    where: assertion?.kind === "dataRowCount" ? runInputRowsFromValue(assertion.where) : [],
    path: assertion?.kind === "outputEquals" ? assertion.path : "",
    expectedKind: expected === null ? "null" : typeof expected === "number" ? "number"
      : typeof expected === "boolean" ? "boolean" : "text",
    expectedValue: expected == null ? "" : String(expected),
    outcome: assertion?.kind === "taskOutcome" ? assertion.outcome : "",
  };
}

function serializeAssertion(draft: AssertionDraft): WorkflowScenarioAssertion {
  if (draft.kind === "runStatus") return { kind: draft.kind, status: draft.status as keyof typeof runStatuses };
  if (draft.kind === "failedNode") {
    if (!draft.nodeId) throw new Error("请选择要核对的节点。");
    return { kind: draft.kind, nodeId: draft.nodeId };
  }
  if (draft.kind === "outputEquals") {
    const path = draft.path.trim();
    if (!path) throw new Error("请填写返回字段路径。");
    if (path.length > workflowScenarioFieldLimits.outputPath || !workflowScenarioOutputPathPattern.test(path))
      throw new Error("请输入以点分隔的返回字段路径。");
    if (draft.expectedKind === "null") return { kind: draft.kind, path, expected: null };
    const { input, errors } = readRunInputRows([{ key: path, value: draft.expectedValue, kind: draft.expectedKind }]);
    if (errors.length) throw new Error(errors.join(" "));
    const expected = input[path];
    if (typeof expected !== "string" && typeof expected !== "number" && typeof expected !== "boolean")
      throw new Error("预期值须为文本、数值、布尔或空值。");
    if (typeof expected === "string" && expected.length > workflowScenarioFieldLimits.expectedText)
      throw new Error(`预期文本最多 ${workflowScenarioFieldLimits.expectedText} 字符。`);
    return { kind: draft.kind, path, expected };
  }
  const count = Number(draft.count);
  if (!draft.count.trim() || !Number.isSafeInteger(count) || count < 0 || count > workflowScenarioFieldLimits.count)
    throw new Error(`预期数量应为 0 到 ${workflowScenarioFieldLimits.count} 之间的整数。`);
  if (draft.kind === "dataRowCount") {
    const { errors, input } = readRunInputRows(draft.where);
    if (errors.length) throw new Error(errors.join(" "));
    for (const value of Object.values(input)) {
      if (value !== null && !["string", "number", "boolean"].includes(typeof value))
        throw new Error("结果行条件支持文本、数值、布尔与 null。");
    }
    return { kind: draft.kind, count, where: input as Record<string, string | number | boolean | null> };
  }
  if (!draft.nodeId) throw new Error("请选择要核对的节点。");
  if (draft.kind === "nodeVisits") return { kind: draft.kind, nodeId: draft.nodeId, count };
  if (draft.kind === "taskOutcome") {
    const outcome = draft.outcome.trim();
    if (!outcome) throw new Error("请填写办理动作编码。");
    if (outcome.length > workflowScenarioFieldLimits.outcome)
      throw new Error(`办理动作编码最多 ${workflowScenarioFieldLimits.outcome} 字符。`);
    return { kind: draft.kind, nodeId: draft.nodeId, outcome, count };
  }
  const userId = draft.userId.trim() ? Number(draft.userId) : undefined;
  if (userId !== undefined && (!Number.isSafeInteger(userId) || userId <= 0)) throw new Error("办理人账号 ID 应为正整数。");
  return {
    kind: draft.kind, nodeId: draft.nodeId, count,
    userId, status: (draft.status || undefined) as keyof typeof taskStatuses | undefined,
  };
}

function InputRows({ rows, onChange, label }: {
  rows: RunInputRow[];
  onChange: (next: RunInputRow[]) => void;
  label: string;
}) {
  function update(index: number, changes: Partial<RunInputRow>) {
    onChange(rows.map((row, i) => i === index ? { ...row, ...changes } : row));
  }
  return (
    <div className="space-y-2">
      {rows.map((row, index) => (
        <div key={index} className="grid min-w-0 grid-cols-[minmax(0,1fr)_5rem_auto] gap-2">
          <Input aria-label={`${label}字段 ${index + 1}`} value={row.key}
            onChange={event => update(index, { key: event.target.value })} placeholder="字段名" />
          <select aria-label={`${label}类型 ${index + 1}`} className={selectClass} value={row.kind ?? "auto"}
            onChange={event => update(index, { kind: event.target.value as RunInputKind })}>
            {inputKinds.map(([kind, name]) => <option key={kind} value={kind}>{name}</option>)}
          </select>
          <Button variant="ghost" type="button" size="sm" aria-label={`删除${label}字段 ${index + 1}`}
            onClick={() => onChange(rows.filter((_, i) => i !== index))}>删除</Button>
          <Textarea aria-label={`${label}值 ${index + 1}`} className="col-span-full min-h-9 resize-y"
            rows={1} value={row.value} onChange={event => update(index, { value: event.target.value })} placeholder="值" />
        </div>
      ))}
      <Button variant="outline" type="button" size="sm" onClick={() => onChange([...rows, blankRow()])}>添加{label}字段</Button>
    </div>
  );
}

function AssertionFields({ row, kinds, nodes, onChange }: {
  row: AssertionDraft;
  kinds: AssertionKind[];
  nodes: NodeChoice[];
  onChange: (next: AssertionDraft) => void;
}) {
  const change = (patch: Partial<AssertionDraft>) => onChange({ ...row, ...patch });
  const usesNode = ["nodeVisits", "taskCount", "taskOutcome", "failedNode"].includes(row.kind);
  return (
    <div className="grid min-w-0 gap-2">
      <label className="grid gap-1">
        断言类型
        <select className={selectClass} value={row.kind} onChange={event => {
          const kind = event.target.value as AssertionKind;
          change({ kind, status: kind === "runStatus" ? "success" : "" });
        }}>
          {kinds.map(kind => <option value={kind} key={kind}>{assertionLabels[kind]}</option>)}
        </select>
      </label>
      {usesNode && (
        <label className="grid gap-1">
          目标节点
          <select className={selectClass} value={row.nodeId} onChange={event => change({ nodeId: event.target.value })}>
            <option value="">选择节点</option>
            {row.nodeId && !nodes.some(node => node.id === row.nodeId) && <option value={row.nodeId}>{row.nodeId}（当前版本未找到）</option>}
            {nodes.map(node => <option key={node.id} value={node.id}>{node.name || node.id}</option>)}
          </select>
        </label>
      )}
      {row.kind === "runStatus" && (
        <label className="grid gap-1">
          预期终态
          <select className={selectClass} value={row.status} onChange={event => change({ status: event.target.value })}>
            {Object.entries(runStatuses).map(([status, label]) => <option key={status} value={status}>{label}</option>)}
          </select>
        </label>
      )}
      {row.kind === "taskCount" && (
        <div className="grid min-w-0 gap-2 sm:grid-cols-2">
          <label className="grid gap-1">
            办理人账号 ID（可选）
            <Input type="number" min={1} value={row.userId} onChange={event => change({ userId: event.target.value })} />
          </label>
          <label className="grid gap-1">
            待办状态
            <select className={selectClass} value={row.status} onChange={event => change({ status: event.target.value })}>
              <option value="">任意状态</option>
              {Object.entries(taskStatuses).map(([status, label]) => <option key={status} value={status}>{label}</option>)}
            </select>
          </label>
        </div>
      )}
      {row.kind === "taskOutcome" && (
        <label className="grid gap-1">
          办理动作编码
          <Input value={row.outcome} maxLength={workflowScenarioFieldLimits.outcome} placeholder="例如 approved"
            onChange={event => change({ outcome: event.target.value })} />
        </label>
      )}
      {row.kind === "outputEquals" && (
        <div className="grid min-w-0 gap-2">
          <label className="grid gap-1">
            返回字段路径
            <Input value={row.path} maxLength={workflowScenarioFieldLimits.outputPath} placeholder="例如 resolution 或 alarm.status"
              onChange={event => change({ path: event.target.value })} />
          </label>
          <div className="grid min-w-0 gap-2 sm:grid-cols-2">
            <label className="grid gap-1">
              预期值类型
              <select className={selectClass} value={row.expectedKind}
                onChange={event => change({ expectedKind: event.target.value as ExpectedKind })}>
                {expectedKinds.map(([kind, label]) => <option key={kind} value={kind}>{label}</option>)}
              </select>
            </label>
            {row.expectedKind !== "null" && (
              <label className="grid gap-1">
                预期值
                <Input value={row.expectedValue} maxLength={workflowScenarioFieldLimits.expectedText} placeholder={row.expectedKind === "boolean" ? "true 或 false" : undefined}
                  onChange={event => change({ expectedValue: event.target.value })} />
              </label>
            )}
          </div>
        </div>
      )}
      {row.kind === "dataRowCount" && <InputRows rows={row.where} onChange={where => change({ where })} label="结果匹配" />}
      {row.kind !== "runStatus" && row.kind !== "failedNode" && row.kind !== "outputEquals" && (
        <label className="grid gap-1">
          预期数量
          <Input type="number" min={0} max={workflowScenarioFieldLimits.count} value={row.count} onChange={event => change({ count: event.target.value })} />
        </label>
      )}
    </div>
  );
}

function describeAssertion(assertion: WorkflowScenarioAssertion, nodes: NodeChoice[]) {
  const name = "nodeId" in assertion ? nodes.find(node => node.id === assertion.nodeId)?.name || assertion.nodeId : "";
  switch (assertion.kind) {
    case "runStatus": return `运行终态为${runStatuses[assertion.status]}`;
    case "nodeVisits": return `${name}成功执行 ${assertion.count} 次`;
    case "failedNode": return `${name}执行失败`;
    case "taskCount": return [
      name, assertion.userId ? `账号 ${assertion.userId}` : "",
      assertion.status ? taskStatuses[assertion.status as keyof typeof taskStatuses] ?? assertion.status : "",
      `${assertion.count} 条待办`,
    ].filter(Boolean).join(" · ");
    case "taskOutcome": return `${name} · 办理动作 ${assertion.outcome} · ${assertion.count} 次`;
    case "outputEquals": return `返回字段 ${assertion.path} = ${JSON.stringify(assertion.expected)}`;
    case "dataRowCount": return `${Object.entries(assertion.where).map(([key, value]) =>
      `${key} = ${JSON.stringify(value)}`).join(" 且 ") || "全部结果"} · ${assertion.count} 行`;
  }
}

function TrialHistory({ workflowId, version, runs, nodes = [], selected, onSelect, onLocate, revisions }: {
  workflowId: string;
  version: number;
  runs: HistoryItem[];
  nodes?: NodeChoice[];
  selected: string | null;
  onSelect: (runId: string) => void;
  onLocate?: (nodeId: string) => void;
  revisions?: ReadonlyMap<string, number>;
}) {
  const utils = trpc.useUtils();
  const report = trpc.workflow.scenarioReport.useQuery(
    { workflowId, scenarioRunId: selected ?? "" },
    {
      enabled: Boolean(selected),
      retry: false,
      refetchInterval: ({ state }) => {
        if (state.error || !state.data) return false;
        if (state.data.status === "pending") return 1600;
        return state.data.childRuns.length > 0 ? 10000 : false;
      },
    }
  );
  const data = report.isSuccess ? report.data : undefined;
  const savedStatus = runs.find(run => run.id === data?.id)?.status;
  const refreshHistory = () => void utils.workflow.scenarioList.invalidate({ workflowId });
  if (!runs.length && !selected) return <p className="text-sm text-muted-foreground">暂无试跑报告。</p>;
  return (
    <div className="min-w-0 space-y-3">
      <ul className="grid gap-1">
        {runs.map(run => (
          <li key={run.id}>
            <button type="button" aria-pressed={selected === run.id}
              className="w-full break-words rounded-md border border-border px-3 py-2 text-left text-sm aria-pressed:bg-muted"
              onClick={() => onSelect(run.id)}>
              <strong>{run.scenarioName}</strong>
              <span className="ml-2 text-muted-foreground">
                v{run.definitionVersion} · 场景修订 {run.scenarioRevision} · {stateLabels[data?.id === run.id ? data.status : run.status]}
                {run.definitionVersion !== version ? " · 历史版本" : ""}
                {(revisions?.get(run.scenarioId) ?? run.scenarioRevision) > run.scenarioRevision ? " · 场景已修改，需复跑" : ""}
              </span>
              <time className="block text-xs text-muted-foreground" dateTime={run.createdAt.toISOString()}>
                {run.createdAt.toLocaleString("zh-CN")}
              </time>
            </button>
          </li>
        ))}
      </ul>
      {selected && report.isPending && <p role="status">正在读取试跑报告…</p>}
      {report.isError && (
        <div role="alert" className="space-y-2 text-sm">
          <p>{report.error.message}</p>
          <Button variant="outline" size="sm" type="button" onClick={() => void report.refetch()}>重新读取报告</Button>
        </div>
      )}
      {data && (
        <section aria-label="试跑报告" className="min-w-0 space-y-3 rounded-md border border-border p-3 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <strong role="status">{stateLabels[data.status]}</strong>
            <span className="text-muted-foreground">定义 v{data.definitionVersion} · 场景修订 {data.scenarioRevision}</span>
            {data.runStatus && <span>{displayRunStatus(data.runStatus)}</span>}
          </div>
          {data.status === "pending" && data.runStatus === "waiting" && <p>请在测试账号的工作台完成待办后查看断言。</p>}
          {data.error && <p role="alert" className="break-words text-aiflow-danger">{data.error}</p>}
          {data.runId && (
            <Button asChild variant="outline" size="sm">
              <a href={formatConsoleRoute({ section: "runs", view: "monitor", workflowId, runId: data.runId })}
                target="_blank" rel="noopener">打开试跑实例</a>
            </Button>
          )}
          {data.childRuns.length > 0 && (
            <section aria-label="子流程实例" className="space-y-2">
              <h3 className="font-semibold">子流程实例</h3>
              <ul className="grid gap-2">
                {data.childRuns.map(child => (
                  <li key={child.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border px-2.5 py-2">
                    <div className="min-w-0 break-words">
                      <p className="font-medium">{child.nodeName}</p>
                      <p className="text-muted-foreground">
                        固定版本 v{child.version} · 第 {child.attempt} 次调用 · {displayRunStatus(child.childStatus)}
                      </p>
                    </div>
                    <Button asChild variant="outline" size="sm">
                      <a href={formatConsoleRoute({ section: "runs", view: "monitor", workflowId: child.workflowId, runId: child.runId })}
                        target="_blank" rel="noopener" aria-label={`打开子流程实例：${child.nodeName}，第 ${child.attempt} 次调用`}>打开子流程实例</a>
                    </Button>
                  </li>
                ))}
              </ul>
            </section>
          )}
          <ul className="space-y-2">
            {data.assertions.map((item, index) => (
              <li key={index} className="break-words rounded bg-muted/50 px-2.5 py-2">
                <p className={item.passed ? "" : "text-aiflow-danger"}>{item.passed ? "通过" : "失败"} · {describeAssertion(item.assertion, nodes)}</p>
                <p className="text-muted-foreground">实际值 {JSON.stringify(item.actual) ?? "未知"}</p>
                {!item.passed && data.definitionVersion === version && onLocate && "nodeId" in item.assertion && (
                  <Button type="button" size="sm" variant="link" onClick={() => {
                    if ("nodeId" in item.assertion) onLocate(item.assertion.nodeId);
                  }}>定位到画布</Button>
                )}
              </li>
            ))}
          </ul>
          {savedStatus === "pending" && data.status !== "pending" && (
            <Button type="button" size="sm" variant="ghost" onClick={refreshHistory}>更新报告列表</Button>
          )}
        </section>
      )}
    </div>
  );
}

export function WorkflowScenarioReview({ workflowId, version }: { workflowId: string; version: number }) {
  const cases = trpc.workflow.scenarioList.useQuery({ workflowId, definitionVersion: version }, { retry: false });
  const [selected, setSelected] = useState<string | null>(null);
  const workflow = trpc.workflow.get.useQuery({ id: workflowId }, {
    enabled: cases.data?.definitionVersion === version && cases.data.runs.length > 0,
    retry: false,
  });
  if (cases.isPending) return <p role="status">正在读取试跑证据…</p>;
  if (cases.isError) return (
    <div role="alert" className="space-y-2 text-sm">
      <p>试跑证据读取失败。</p>
      <Button type="button" size="sm" variant="outline" onClick={() => void cases.refetch()}>重新读取试跑证据</Button>
    </div>
  );
  const { runs, scenarios } = cases.data;
  const attempted = new Set(runs.map(run => run.scenarioId));
  const untested = scenarios.filter(scenario => !attempted.has(scenario.id));
  const revisions = new Map(scenarios.map(scenario => [scenario.id, scenario.revision]));
  const nodes = workflow.isSuccess && workflow.data.definitionVersion === version ? workflow.data.definition.nodes : [];
  return (
    <section aria-label="业务场景试跑证据" className="space-y-3 rounded-lg border border-border p-3">
      <h2 className="text-sm font-semibold">v{version} 业务场景试跑证据</h2>
      {untested.length > 0 && (
        <ul aria-label="此版本未试跑的场景" className="space-y-1 text-sm text-muted-foreground">
          {untested.map(scenario => <li key={scenario.id} className="break-words">{scenario.name} · 此版本未试跑</li>)}
        </ul>
      )}
      <TrialHistory workflowId={workflowId} version={version} runs={runs} nodes={nodes}
        selected={runs.find(run => run.id === selected)?.id ?? runs[0]?.id ?? null} onSelect={setSelected} revisions={revisions} />
    </section>
  );
}

function getStoredAttempt(scope: string | null, workflowId: string): Attempt | null {
  if (!scope) return null;
  try {
    const value: Attempt | null = JSON.parse(sessionStorage.getItem(scope) ?? "null");
    return value && value.workflowId === workflowId && typeof value.scenarioId === "string" && typeof value.requestId === "string"
      && Number.isInteger(value.expectedRevision) && Number.isInteger(value.expectedDefinitionVersion) ? value : null;
  } catch {
    return null;
  }
}

function storeAttempt(scope: string | null, attempt: Attempt | null) {
  if (!scope) return;
  try {
    if (attempt) sessionStorage.setItem(scope, JSON.stringify(attempt));
    else sessionStorage.removeItem(scope);
  } catch {
    // The in-memory attempt still supports retries while the dialog is open.
  }
}

export default function WorkflowScenarioDialog({
  workflowId, workflowName, isPublished, draftDirty, nodes, definition, onSaveDraft, onClose, trigger,
}: {
  workflowId: string;
  workflowName: string;
  isPublished: boolean;
  draftDirty: boolean;
  nodes: NodeChoice[];
  definition: unknown;
  onSaveDraft?: () => Promise<void>;
  onClose: () => void;
  trigger: HTMLElement | null;
}) {
  const utils = trpc.useUtils();
  const actor = utils.auth.me.getData();
  const scope = actor ? `flow:scenario-run/${actor.id}/${workflowId}` : null;
  const cases = trpc.workflow.scenarioList.useQuery({ workflowId }, { retry: false });
  const save = trpc.workflow.scenarioSave.useMutation({ retry: false });
  const run = trpc.workflow.scenarioRun.useMutation({ retry: false });
  const [editing, setEditing] = useState<{ id: string; revision: number } | null>(null);
  const [selectedRun, setSelectedRun] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [inputRows, setInputRows] = useState<RunInputRow[]>([]);
  const suggestedInputs = useMemo(() => workflowInputSuggestions(definition).map(row =>
    row.kind === "text" ? { ...row, kind: "auto" as const } : row
  ), [definition]);
  const [assertions, setAssertions] = useState<AssertionDraft[]>(() => [newAssertion()]);
  const [pending, setPending] = useState(() => getStoredAttempt(scope, workflowId));
  const [savingDraft, setSavingDraft] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const blocked = useRef(false);
  const locate = useRef<string | null>(null);
  const busy = save.isPending || run.isPending || savingDraft;
  const data = cases.isSuccess ? cases.data : undefined;
  const canEdit = data?.enabled && data.canEdit;
  const canRun = data?.enabled && data.canRun;
  const kinds: AssertionKind[] = ["nodeVisits", "failedNode"];
  if (data?.flowType === "data") kinds.push("dataRowCount");
  else kinds.push("taskCount", "taskOutcome", "outputEquals");
  const terminalKey = assertions.find(item => item.kind === "runStatus")?.key;
  function setAttempt(next: Attempt | null) {
    setPending(next);
    storeAttempt(scope, next);
  }
  function beginEdit(scenario?: NonNullable<typeof data>["scenarios"][number]) {
    setEditing(scenario ? { id: scenario.id, revision: scenario.revision } : null);
    setName(scenario?.name ?? "");
    setInputRows(runInputRowsFromValue(scenario?.input ?? {}));
    setAssertions(scenario ? scenario.assertions.map(newAssertion) : [newAssertion()]);
    setError("");
    setMessage("");
  }
  async function saveScenario() {
    if (!canEdit || blocked.current) return;
    blocked.current = true;
    setError("");
    setMessage("");
    try {
      if (!name.trim()) throw new Error("请输入场景名称。");
      const { errors, input } = readRunInputRows(inputRows);
      if (errors.length) throw new Error(errors.join(" "));
      const checks = assertions.map(serializeAssertion);
      if (checks.filter(assertion => assertion.kind === "runStatus").length !== 1)
        throw new Error("场景须指定一个预期运行终态。");
      await save.mutateAsync({ workflowId, scenarioId: editing?.id, expectedRevision: editing?.revision,
        name: name.trim(), input: input as Parameters<typeof save.mutateAsync>[0]["input"], assertions: checks });
      beginEdit();
      setMessage("场景已保存。");
      await cases.refetch();
    } catch (error) {
      setError(error instanceof Error ? error.message : "场景保存失败。");
    } finally {
      blocked.current = false;
    }
  }
  async function saveCandidate() {
    if (!onSaveDraft || blocked.current) return;
    blocked.current = true;
    setSavingDraft(true);
    setError("");
    setMessage("");
    try {
      await onSaveDraft();
      await cases.refetch();
      setMessage("候选草稿已保存，请核对版本后发起试跑。");
    } catch (error) {
      setError(error instanceof Error ? error.message : "候选草稿保存失败。");
    } finally {
      setSavingDraft(false);
      blocked.current = false;
    }
  }
  async function start(attempt: Attempt) {
    if (!canEdit || blocked.current) return;
    blocked.current = true;
    setError("");
    setMessage("");
    setAttempt(attempt);
    try {
      const result = await run.mutateAsync(attempt);
      setAttempt(null);
      setSelectedRun(result.id);
      await cases.refetch();
    } catch (failure) {
      const error = failure as Error & { data?: { code?: string } };
      const definitive = ["BAD_REQUEST", "FORBIDDEN", "UNAUTHORIZED", "NOT_FOUND", "CONFLICT", "PRECONDITION_FAILED"]
        .includes(error.data?.code ?? "");
      if (definitive) {
        setAttempt(null);
        setError(error.message);
        await cases.refetch();
      } else {
        setError("试跑接单结果待核对。再次核对会使用原请求编号。");
      }
    } finally {
      blocked.current = false;
    }
  }
  return (
    <Dialog open onOpenChange={open => { if (!open && !busy) onClose(); }}>
      <DialogContent className="max-h-[calc(100dvh-1rem)] w-[calc(100vw-1rem)] max-w-3xl overflow-y-auto sm:max-w-3xl"
        showCloseButton={!busy} onCloseAutoFocus={event => {
          if (locate.current) {
            event.preventDefault();
            window.dispatchEvent(new CustomEvent("flow:focus-node", { detail: { nodeId: locate.current, focusInspector: true } }));
          } else if (trigger?.isConnected) {
            event.preventDefault();
            trigger.focus();
          }
        }}>
        <DialogHeader className="pr-5 text-left">
          <DialogTitle>业务场景试跑</DialogTitle>
          <DialogDescription className="break-words">{workflowName}{data ? ` · 当前保存的候选版本 v${data.definitionVersion}` : ""}</DialogDescription>
        </DialogHeader>
        {cases.isPending && <p role="status">正在读取场景…</p>}
        {cases.isError && <div role="alert" className="space-y-2"><p>{cases.error.message}</p>
          <Button variant="outline" size="sm" type="button" onClick={() => void cases.refetch()}>重新读取场景</Button>
        </div>}
        {data && (
          <div className="min-w-0 space-y-4 text-sm">
            {!data.enabled && <p>业务场景试跑仅在服务器指定的测试项目开放。</p>}
            {isPublished && canEdit && <p>请在测试项目中准备草稿版，保存后进行试跑。</p>}
            {canEdit && !isPublished && !canRun && <p>当前账号可以维护场景，发起试跑需要运行权限。</p>}
            {canRun && <p className="text-muted-foreground">
              试跑会在测试项目生成实例{data.flowType !== "data" && "，人工操作会产生测试待办"}。
            </p>}
            {draftDirty && canEdit && !isPublished && (
              <div className="space-y-2 rounded-md bg-muted/50 p-3">
                <p>画布有未保存修改。请先保存候选草稿，再发起试跑。</p>
                {onSaveDraft && <Button variant="outline" size="sm" type="button" disabled={busy || Boolean(pending)}
                  onClick={() => void saveCandidate()}>保存候选草稿</Button>}
              </div>
            )}
            {pending && canEdit && (
              <div className="space-y-2 rounded-md bg-muted/50 p-3">
                <p>上次试跑接单待核对 · 定义 v{pending.expectedDefinitionVersion}。</p>
                <Button type="button" size="sm" variant="outline" disabled={busy}
                  onClick={() => void start(pending)}>核对上次试跑</Button>
              </div>
            )}
            {error && <p role="alert" className="break-words text-aiflow-danger">{error}</p>}
            {message && <p role="status">{message}</p>}
            {data.scenarios.length > 0 && (
              <section aria-label="已保存场景" className="space-y-2">
                <h2 className="font-semibold">已保存场景</h2>
                <ul className="space-y-2">
                  {data.scenarios.map(scenario => (
                    <li key={scenario.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border p-2.5">
                      <span className="break-words font-medium">{scenario.name} · 修订 {scenario.revision}</span>
                      {canEdit && <div className="flex gap-2">
                        <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => beginEdit(scenario)}>编辑</Button>
                        <Button type="button" size="sm" disabled={!canRun || busy || draftDirty || isPublished || Boolean(pending) || cases.isFetching}
                          onClick={() => void start({ workflowId, scenarioId: scenario.id, expectedRevision: scenario.revision,
                            expectedDefinitionVersion: data.definitionVersion, requestId: newOperationUuid() })}>发起试跑</Button>
                      </div>}
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {canEdit && (
              <fieldset disabled={busy} className="min-w-0 space-y-3 rounded-md border border-border p-3">
                <legend className="px-1 font-semibold">{editing ? `编辑场景 · 修订 ${editing.revision}` : "新建场景"}</legend>
                <label className="grid gap-1">
                  场景名称
                  <Input value={name} onChange={event => setName(event.target.value)} maxLength={120} />
                </label>
                <InputRows rows={inputRows} onChange={setInputRows} label="输入" />
                {suggestedInputs.length > 0 && (
                  <Button type="button" size="sm" variant="outline"
                    disabled={!suggestedInputs.some(row => !inputRows.some(existing => existing.key.trim() === row.key))}
                    onClick={() => setInputRows(rows => appendMissingWorkflowInputs(rows, suggestedInputs))}>
                    从流程引用补充输入字段
                  </Button>
                )}
                {assertions.map((item, index) => (
                  <div key={item.key} className="space-y-2 rounded-md bg-muted/50 p-2.5">
                    <AssertionFields row={item} kinds={item.key === terminalKey ? ["runStatus"] : kinds} nodes={nodes} onChange={updated =>
                      setAssertions(assertions.map((row, i) => i === index ? updated : row))} />
                    {item.key !== terminalKey && <Button type="button" size="sm" variant="ghost" aria-label={`移除第 ${index + 1} 条断言`}
                      onClick={() => setAssertions(assertions.filter(row => row.key !== item.key))}>移除断言</Button>}
                  </div>
                ))}
                <div className="flex flex-wrap gap-2">
                  <Button variant="outline" type="button" size="sm" disabled={assertions.length >= 20}
                    onClick={() => setAssertions([...assertions, newAssertion(
                      terminalKey ? { kind: "nodeVisits", nodeId: "", count: 1 } : undefined
                    )])}>添加断言</Button>
                  <Button type="button" size="sm" onClick={() => void saveScenario()}>保存场景</Button>
                  {editing && <Button variant="ghost" type="button" size="sm" onClick={() => beginEdit()}>返回新建</Button>}
                </div>
              </fieldset>
            )}
            {(data.enabled || data.runs.length > 0) && (
              <section aria-label="试跑历史" className="space-y-2">
                <h2 className="font-semibold">试跑历史</h2>
                <TrialHistory workflowId={workflowId} version={data.definitionVersion} nodes={nodes}
                  runs={data.runs} selected={selectedRun ?? data.runs[0]?.id ?? null} onSelect={setSelectedRun}
                  onLocate={draftDirty || busy ? undefined : nodeId => { locate.current = nodeId; onClose(); }} />
              </section>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
