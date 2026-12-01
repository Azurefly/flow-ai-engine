import { ConfigDisclosure } from "./ConfigDisclosure";
import { ParticipantRouteConditionEditor, type ParticipantRoutingEditorContext } from "./ParticipantRouteConditionEditor";
import { useRuleNavigationFocus } from "@/hooks/useRuleNavigationFocus";
import { SERVICE_NODE_CONFIG_GROUPS } from "@shared/service-node-config-groups";
import { usesNodeValueReferences } from "@shared/node-value-reference";
import { NodeValueEditor, NodeValueSources } from "./NodeValueEditor";
import { DerivedValueEditor } from "./DerivedValueEditor";
import { DataflowFieldListEditor } from "./DataflowFieldListEditor";
import { DataflowColumnInput } from "./DataflowColumnInput";
import { NodeNumberInput } from "./NodeNumberInput";
import { isDataflowFieldList } from "@shared/dataflow-field-list";
import { OPERATE_CONFIG_GROUPS } from "@shared/operate-config-groups";
import { compareRouterRulePriority, normalizeReferenceRouterConfig, normalizeReferenceRouterRule, type NormalizedRouterRule } from "@shared/reference-router-config";
import { conditionText } from "@shared/approval-condition-presentation";
import { operateParticipantFields } from "@shared/operate-participant-fields";
import { TaskFormSchemaEditor } from "./TaskFormSchemaEditor";
import { WorkflowOutcomeEditor } from "./WorkflowOutcomeEditor";
import { useEffect, useState, useId, useContext } from "react";
import { GitBranch, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { LlmGovernanceEditor } from "./LlmGovernanceEditor";
import { LlmOutputSchemaEditor } from "./LlmOutputSchemaEditor";
import { AggregateMetricEditor } from "./aggregate-metric-editor";
import {
  DATA_FIELD_EDITOR_PROFILES,
  dataFieldEditorKey,
  newDataFieldItem,
  updateDataFieldItem,
} from "./workflow-data-field-editor";
import { type FlowNodeDefinition, type FlowNodeType, type NodeConfig } from "@shared/workflow-node-contract";
import { isConfigRecord, renameConfigProperty } from "./workflow-config-editor";

// Reuse one static class token; emitted class values and handlers are unchanged.
export const mutedToneClass = "text-muted-foreground";
// Shared presentation strings keep equivalent controls consistent without changing handlers.
const surfaceClass1 = "aiflow-type-control h-11 min-h-11 min-w-0 rounded border border-border bg-card px-2 text-foreground outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100 disabled:bg-muted min-[1024px]:h-9 min-[1024px]:min-h-0";
const canvasFieldLabelClass = ("aiflow-type-control grid min-w-0 gap-1 " + mutedToneClass);
const canvasRemoveClass = (mutedToneClass + " hover:text-red-600");
const canvasCompactControlClass = "aiflow-type-control h-7";
const canvasFieldGroupClass = "grid gap-1.5";
const canvasCompactLabelClass = ("aiflow-type-control grid min-w-0 gap-1 font-medium " + mutedToneClass);
const canvasNestedCardClass = "node-config-nested grid min-w-0 gap-2 rounded border border-border bg-card p-2";
const canvasRemoveFieldClass = ("rounded px-1 " + mutedToneClass + " hover:text-red-600");
export const canvasBodyHelpClass = ("aiflow-type-body " + mutedToneClass);
const canvasFieldErrorClass = "aiflow-type-body text-red-600";

export type NodeKind = FlowNodeType;

export function ConfigFieldEditor({
  field,
  value,
  fallback,
  disabled,
  runtimeOptions,
  fieldSuggestions,
  runtimePlaceholder = "请选择",
  runtimeError,
  onRetryOptions,
  aggregateMetrics = false,
  nodeKind,
  routeTargetLabels,
  routeNavigation,
  participantRouting,
  outcomeMode,
  operateConfig,
  onChange,
}: {
  field: FlowNodeDefinition["fields"][number];
  value: unknown;
  fallback: unknown;
  disabled: boolean;
  runtimeOptions?: Array<{ value: string; label: string; disabled?: boolean; reason?: string }>;
  fieldSuggestions?: string[];
  runtimePlaceholder?: string;
  runtimeError?: string;
  onRetryOptions?: () => void;
  aggregateMetrics?: boolean;
  nodeKind?: NodeKind;
  routeTargetLabels?: Record<string, string>;
  routeNavigation?: RouteNavigation;
  participantRouting?: ParticipantRoutingEditorContext;
  outcomeMode?: string;
  operateConfig?: NodeConfig;
  onChange: (value: unknown) => void;
}) {
  const effectiveValue = value === undefined ? fallback : value;
  // Keep a local editing draft while committing accepted text on every input.
  // The parent key still resets drafts when switching nodes or fields.
  const scalarValue =
    effectiveValue != null && typeof effectiveValue !== "object"
      ? String(effectiveValue)
      : "";
  const suggestionId = useId();
  const valueSources = useContext(NodeValueSources);
  const inputColumns = valueSources.find(source => source.key === "input")?.fields.map(field => field.value);
  const [draft, setDraft] = useState(scalarValue);
  useEffect(() => setDraft(scalarValue), [scalarValue]);
  const label = (
    <span className="aiflow-type-control flex items-center gap-1 font-semibold text-foreground">
      {field.required && <i className="not-italic text-red-500">*</i>}
      {field.label}
    </span>
  );
  const inputClass =
    ("aiflow-type-control h-11 min-h-11 w-full rounded-md border border-border bg-card px-2.5 text-foreground outline-none transition focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100 disabled:bg-muted disabled:" + mutedToneClass + " min-[1024px]:h-9 min-[1024px]:min-h-0");
  if (nodeKind === "llm" && field.key === "governance")
    return <LlmGovernanceEditor value={effectiveValue} disabled={disabled} onChange={onChange} />;
  if (nodeKind === "llm" && field.key === "outputSchema")
    return <LlmOutputSchemaEditor value={effectiveValue} disabled={disabled} onChange={onChange}
      advanced={<NestedStructuredValueEditor value={effectiveValue} disabled={disabled} onChange={onChange} />} />;
  if (nodeKind === "operate" && field.key === "outcomes")
    return (
      <WorkflowOutcomeEditor
        value={effectiveValue}
        mode={outcomeMode ?? "legacy_cancel"}
        config={operateConfig}
        idPrefix={suggestionId}
        disabled={disabled}
        targets={routeTargetLabels}
        onChange={onChange}
        advanced={
          <NestedStructuredValueEditor
            value={effectiveValue}
            disabled={disabled}
            onChange={onChange}
          />
        }
      />
    );
  if (nodeKind === "operate" && field.key === "formSchema")
    return (
      <TaskFormSchemaEditor
        value={effectiveValue}
        disabled={disabled}
        onChange={onChange}
        advanced={
          <NestedStructuredValueEditor
            value={effectiveValue}
            disabled={disabled}
            onChange={onChange}
          />
        }
      />
    );
  if (
    aggregateMetrics &&
    Array.isArray(effectiveValue) &&
    effectiveValue.every(isConfigRecord)
  )
    return (
      <AggregateMetricEditor
        value={effectiveValue}
        disabled={disabled}
        suggestions={inputColumns}
        onChange={onChange}
      />
    );
  if (runtimeOptions) {
    const current = String(effectiveValue ?? "");
    const selectedOption=runtimeOptions.find(option=>option.value===current);
    const availabilityError=runtimeError || (selectedOption?.disabled ? selectedOption.reason || "当前选择尚不可执行，请选择可用资源。" : undefined);
    const currentAvailable = runtimeOptions.some(
      option => option.value === current
    );
    return (
      <div className={canvasFieldGroupClass}>
        <label className={canvasFieldGroupClass}>
          {label}
          <select
            className={inputClass}
            aria-invalid={Boolean(availabilityError) || undefined}
            aria-describedby={availabilityError ? `${suggestionId}-availability` : undefined}
            disabled={disabled}
            value={current}
            onChange={event => onChange(event.target.value)}
          >
            <option value="">{runtimePlaceholder}</option>
            {current && !currentAvailable && (
              <option value={current}>当前选择不可用 · {current}</option>
            )}
            {runtimeOptions.map(option => (
              <option
                key={option.value}
                value={option.value}
                disabled={"disabled" in option && Boolean(option.disabled)}
              >
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <FieldHelp help={field.help} />
        {availabilityError && (
          <p id={`${suggestionId}-availability`} role="alert" className={canvasFieldErrorClass}>
            {availabilityError}
          </p>
        )}
        {availabilityError && onRetryOptions && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onRetryOptions}
          >
            重新加载选项
          </Button>
        )}
      </div>
    );
  }
  if (field.kind === "boolean")
    return (
      <label className={canvasFieldGroupClass}>
        {label}
        <span className="inline-flex h-9 items-center gap-2 rounded-md border border-border bg-card px-2.5 text-sm text-foreground">
          <input
            type="checkbox"
            checked={Boolean(effectiveValue)}
            disabled={disabled}
            onChange={event => onChange(event.target.checked)}
          />
          {effectiveValue ? "是" : "否"}
        </span>
        <FieldHelp help={field.help} />
      </label>
    );
  if (field.kind === "select")
    return (
      <label className={canvasFieldGroupClass}>
        {label}
        <select
          className={inputClass}
          disabled={disabled}
          value={String(effectiveValue ?? "")}
          onChange={event => onChange(event.target.value)}
        >
          {field.options?.map(option => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        <FieldHelp help={field.help} />
      </label>
    );
  if ((field.kind === "template" || (field.kind === "textarea" && usesNodeValueReferences(nodeKind, field.key))) && (effectiveValue === null || typeof effectiveValue !== "object"))
    return <div className={canvasFieldGroupClass}>
      {label}
      <NodeValueEditor value={effectiveValue} disabled={disabled} label={field.label} multiline={field.kind === "textarea"} textOnly={!["condition", "end"].includes(nodeKind ?? "")} onChange={onChange}/>
      <FieldHelp help={field.help}/>
    </div>;
  if (nodeKind === "subflow" && field.key === "input" && (effectiveValue === null || typeof effectiveValue !== "object"))
    return <div className={canvasFieldGroupClass}>{label}<NodeValueEditor singleReference value={effectiveValue} disabled={disabled} label={field.label} onChange={onChange}/><FieldHelp help="传入一组字段数据；默认使用流程启动输入。"/><div className="node-value-actions"><button type="button" disabled={disabled} onClick={() => onChange({})}>改为逐项填写字段</button></div></div>;
  if (field.kind === "textarea")
    return (
      <label className={canvasFieldGroupClass}>
        {label}
        <textarea
          className={"min-h-20 w-full rounded-md border border-border bg-card p-2.5 text-sm text-foreground outline-none transition focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100 disabled:bg-muted disabled:" + mutedToneClass}
          value={draft}
          onChange={event => {
            setDraft(event.target.value);
            onChange(event.target.value);
          }}
          disabled={disabled}
        />
        <FieldHelp help={field.help} />
      </label>
    );
  if (field.kind === "json")
    return (
      <StructuredValueEditor
        field={field}
        nodeKind={nodeKind}
        value={effectiveValue}
        inputColumns={inputColumns}
        disabled={disabled}
        routeNavigation={routeNavigation}
        participantRouting={participantRouting}
        onChange={onChange}
      />
    );
  if (
    field.kind === "template" &&
    effectiveValue &&
    typeof effectiveValue === "object"
  )
    return (
      <StructuredValueEditor
        field={field}
        nodeKind={nodeKind}
        value={effectiveValue}
        disabled={disabled}
        onChange={onChange}
      />
    );
  if (field.kind === "number")
    return (
      <label className={canvasFieldGroupClass}>
        {label}
        <NodeNumberInput
          field={field}
          className={inputClass}
          value={value === null ? "" : effectiveValue}
          onChange={onChange}
          disabled={disabled}
        />
        <FieldHelp help={field.help} />
      </label>
    );
  return (
    <label className={canvasFieldGroupClass}>
      {label}
      <input
        placeholder={
          fieldSuggestions?.length ? "选择上游字段或手动填写" : undefined
        }
        list={fieldSuggestions?.length ? suggestionId : undefined}
        className={inputClass}
        value={draft}
        onChange={event => {
          setDraft(event.target.value);
          onChange(event.target.value);
        }}
        disabled={disabled}
      />
      {fieldSuggestions?.length ? (
        <datalist id={suggestionId}>
          {fieldSuggestions.map(name => (
            <option key={name} value={name} />
          ))}
        </datalist>
      ) : null}
      {/* UX 优化：提示字段来源变化，保留手动填写与原校验、执行规则。 */}
      {fieldSuggestions?.length && draft.trim() && !fieldSuggestions.includes(draft.trim()) ? (
        <p role="status" className="text-xs leading-relaxed text-amber-700 dark:text-amber-300">
          当前字段不在可确认的上游输出中，请核对读取字段、投影或聚合配置。仍可手动填写。
        </p>
      ) : null}
      <FieldHelp help={field.help} />
    </label>
  );
}

export function configFieldValue(
  field: FlowNodeDefinition["fields"][number],
  config: NodeConfig
) {
  const direct = config[field.key];
  if (field.key === "restGetBodyParam" && direct == null && isConfigRecord(config.restAttributeMap)) return config.restAttributeMap.restEntryParam;
  if (direct !== undefined && direct !== null && direct !== "") return direct;
  for (const alias of field.aliases ?? []) {
    const value = config[alias];
    if (value !== undefined && value !== null && value !== "") return value;
  }
  return direct;
}

function structuredValue(value: string) {
  if (value === "true") return true;
  if (value === "false") return false;
  if (value !== "" && Number.isFinite(Number(value))) return Number(value);
  return value;
}

function nextObjectKey(value: NodeConfig) {
  let index = 1;
  let key = "字段名";
  while (Object.prototype.hasOwnProperty.call(value, key)) {
    index += 1;
    key = "字段名" + index;
  }
  return key;
}

function StructuredPropertyNameInput({
  propertyKey,
  record,
  disabled,
  className,
  onChange,
}: {
  propertyKey: string;
  record: NodeConfig;
  disabled: boolean;
  className: string;
  onChange: (value: NodeConfig) => void;
}) {
  const [draft, setDraft] = useState(propertyKey);
  const [error, setError] = useState("");
  useEffect(() => {
    setDraft(propertyKey);
    setError("");
  }, [propertyKey]);
  return (
    <span className="grid min-w-0 gap-1">
      <input
        className={className}
        value={draft}
        disabled={disabled}
        aria-label={"字段 " + propertyKey + " 名称"}
        aria-invalid={!!error}
        onChange={event => {
          setDraft(event.target.value);
          setError("");
        }}
        onBlur={() => {
          if (draft === propertyKey) return;
          const next = renameConfigProperty(record, propertyKey, draft);
          if (next === record) {
            setError("字段名不能为空或重复，已保留原字段。");
            setDraft(propertyKey);
          } else onChange(next);
        }}
      />
      {error && (
        <span role="alert" className={canvasFieldErrorClass}>
          {error}
        </span>
      )}
    </span>
  );
}

function NestedStructuredValueEditor({
  value,
  disabled,
  onChange,
  allowReferences = false,
  label = "字段值",
}: {
  value: unknown;
  disabled: boolean;
  onChange: (value: unknown) => void;
  allowReferences?: boolean;
  label?: string;
}) {
  const inputClass =
    surfaceClass1;
  if (Array.isArray(value)) {
    return (
      <div className={canvasNestedCardClass}>
        {value.map((item, index) => (
          <div
            key={index}
            className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] gap-2"
          >
            <NestedStructuredValueEditor
              value={item}
              disabled={disabled}
              allowReferences={allowReferences}
              label={`${label}第${index + 1}项`}
              onChange={next =>
                onChange(
                  value.map((current, itemIndex) =>
                    itemIndex === index ? next : current
                  )
                )
              }
            />
            <button
              type="button"
              className={canvasRemoveFieldClass}
              disabled={disabled}
              onClick={() =>
                onChange(value.filter((_, itemIndex) => itemIndex !== index))
              }
              aria-label={"删除第" + (index + 1) + "项"}
            >
              <Trash2 size={14} />
            </button>
          </div>
        ))}
        <div className="flex flex-wrap gap-1">
          <Button
            type="button"
            size="sm"
            variant="outline"
            className={canvasCompactControlClass}
            disabled={disabled}
            onClick={() => onChange([...value, ""])}
          >
            <Plus size={12} />
            添加值
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className={canvasCompactControlClass}
            disabled={disabled}
            onClick={() => onChange([...value, {}])}
          >
            <Plus size={12} />
            添加对象
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className={canvasCompactControlClass}
            disabled={disabled}
            onClick={() => onChange([...value, []])}
          >
            <Plus size={12} />
            添加数组
          </Button>
        </div>
      </div>
    );
  }
  if (value && typeof value === "object") {
    const record = value as NodeConfig;
    const entries = Object.entries(record);
    return (
      <div className={canvasNestedCardClass}>
        {entries.map(([key, entryValue], index) => (
          <div
            // Keep the row mounted while its editable property name changes.
            key={index}
            data-config-pair=""
            className="grid min-w-0 grid-cols-[minmax(72px,.6fr)_minmax(0,1.4fr)_auto] gap-2"
          >
            <StructuredPropertyNameInput
              className={inputClass}
              propertyKey={key}
              record={record}
              disabled={disabled}
              onChange={onChange}
            />
            <NestedStructuredValueEditor
              value={entryValue}
              disabled={disabled}
              allowReferences={allowReferences}
              label={`${key}的值`}
              onChange={next => onChange({ ...record, [key]: next })}
            />
            <button
              type="button"
              className={canvasRemoveFieldClass}
              disabled={disabled}
              onClick={() =>
                onChange(
                  Object.fromEntries(
                    entries.filter((_, itemIndex) => itemIndex !== index)
                  )
                )
              }
              aria-label={"删除字段 " + key}
            >
              <Trash2 size={14} />
            </button>
          </div>
        ))}
        <div className="flex flex-wrap gap-1">
          <Button
            type="button"
            size="sm"
            variant="outline"
            className={canvasCompactControlClass}
            disabled={disabled}
            onClick={() => onChange({ ...record, [nextObjectKey(record)]: "" })}
          >
            <Plus size={12} />
            添加字段
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className={canvasCompactControlClass}
            disabled={disabled}
            onClick={() => onChange({ ...record, [nextObjectKey(record)]: {} })}
          >
            <Plus size={12} />
            添加对象字段
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className={canvasCompactControlClass}
            disabled={disabled}
            onClick={() => onChange({ ...record, [nextObjectKey(record)]: [] })}
          >
            <Plus size={12} />
            添加数组字段
          </Button>
        </div>
      </div>
    );
  }
  if (allowReferences) return <NodeValueEditor value={value} disabled={disabled} label={label} onChange={onChange}/>;
  return (
    <input
      className={inputClass}
      value={String(value ?? "")}
      disabled={disabled}
      onChange={event => onChange(structuredValue(event.target.value))}
    />
  );
}

type OriginalFieldSpec = {
  key: string;
  label: string;
  help?: string;
  kind?:
    | "text"
    | "number"
    | "boolean"
    | "yes-no"
    | "structured"
    | "select"
    | "multi-select";
  options?: Array<{ value: string; label: string }>;
  min?: number;
  max?: number;
};

const ORIGINAL_OBJECT_FIELD_SPECS: Record<string, OriginalFieldSpec[]> = {
  zlcxz: [
    { key: "id", label: "流程 ID" },
    { key: "text", label: "流程名称" },
  ],
  bdcz: [
    { key: "bdcz", label: "绑定操作", kind: "structured" },
    {
      key: "bdczjs",
      label: "绑定操作角色",
      help: "发送方表示沿用上一步操作人，接收方表示沿用上一步接收人。",
      kind: "multi-select",
      options: [
        { value: "sender", label: "发送方" },
        { value: "acceptor", label: "接收方" },
      ],
    },
    {
      key: "hqhqsz",
      label: "签收方式",
      help: "或签任意一人通过；会签按比例；顺序会签按指定人员顺序逐一处理。",
      kind: "select",
      options: [
        { value: "", label: "普通单人/领取处理" },
        { value: "orSignFor", label: "或签" },
        { value: "andSignFor", label: "会签" },
        { value: "sequentialSignFor", label: "顺序会签" },
      ],
    },
    {
      key: "xzdfhq",
      label: "指定参与或签/会签的人员",
      help: "留空表示所有候选人；可填写内部用户 ID 列表或原版人员对象。",
      kind: "structured",
    },
    {
      key: "hqtgbfb",
      label: "会签通过百分比",
      help: "1 至 100；留空按 100% 全部通过。",
      kind: "number",
      min: 1,
      max: 100,
    },
  ],
  sxsz: [
    {
      key: "zdglxgfsz",
      label: "自动关联相关方",
      help: "部门、权限部门或直属上级会作为后续接收方补入流程。",
      kind: "multi-select",
      options: [
        { value: "unitWord", label: "相关方所属部门" },
        { value: "authUnitWord", label: "相关方权限部门" },
        { value: "upperAuthUnitWord", label: "相关方直属上级" },
      ],
    },
    { key: "yrdbmsfkcz", label: "引入部门可操作", kind: "yes-no" },
    { key: "xzdzlcjywc", label: "需完成的子流程", kind: "structured" },
  ],
  fsfsz: [
    { key: "fsfbm", label: "发送方编码" },
    {
      key: "fsflzsf",
      label: "发送方流转身份",
      help: "决定下一节点以本人、部门还是权限部门身份继续。",
      kind: "select",
      options: [
        { value: "以本人身份", label: "以本人身份" },
        { value: "以部门身份", label: "以部门身份" },
        { value: "以权限部门身份", label: "以权限部门身份" },
      ],
    },
    { key: "fsfgycz", label: "发送方固有操作" },
    { key: "lsjspz", label: "发送方临时角色", kind: "structured" },
  ],
  jsfsz: [
    { key: "jsfbm", label: "接收方编码" },
    { key: "jsfgycz", label: "接收方固有操作" },
    { key: "lsjspz", label: "接收方临时角色", kind: "structured" },
  ],
  zdzx: [
    { key: "sfzdzx", label: "是否自动执行", kind: "yes-no" },
    { key: "tjsz", label: "自动执行条件", kind: "structured" },
    { key: "code", label: "自动执行代码", kind: "structured" },
  ],
  jdgycz: [
    {
      key: "bj",
      label: "办结状态",
      kind: "yes-no",
      help: "当前状态是否作为办结状态。",
    },
    {
      key: "zdbj",
      label: "自动办结",
      kind: "yes-no",
      help: "进入该状态后是否自动办结。",
    },
    {
      key: "tsbjsyzlc",
      label: "同时办结所有子流程",
      kind: "yes-no",
      help: "办结时是否同步关闭所有子流程。",
    },
    {
      key: "cs",
      label: "抄送通知",
      kind: "yes-no",
      help: "流转至该状态时是否发送抄送通知。",
    },
  ],
};

const ORIGINAL_LIST_ITEM_SPECS: Record<string, OriginalFieldSpec[]> = {
  lysz: [
    { key: "routerRuleId", label: "路由 ID" },
    { key: "routerRuleName", label: "路由名称" },
    { key: "routerRulePriority", label: "优先权重", kind: "number" },
    { key: "mbjd", label: "目标节点" },
    { key: "tjsz", label: "条件设置", kind: "structured" },
    { key: "code", label: "路由代码", kind: "structured" },
  ],
  ywcz: [
    { key: "czid", label: "操作 ID", help: "业务操作唯一标识。" },
    {
      key: "czmc",
      label: "操作名称",
      help: "业务操作不触发流程流转，仅作为功能触发入口。",
    },
  ],
  qxkz: [
    { key: "qxid", label: "权限 ID" },
    { key: "qxmc", label: "权限名称" },
    { key: "qxzr", label: "权限载入", kind: "structured" },
    { key: "glljsz", label: "过滤拦截设置" },
    { key: "fsfsz", label: "发送方设置", kind: "structured" },
    { key: "jsfsz", label: "接收方设置", kind: "structured" },
    { key: "code", label: "权限代码", kind: "structured" },
  ],
  bddx: [
    { key: "bdid", label: "绑定 ID" },
    { key: "bdmc", label: "绑定名称" },
    { key: "bdzr", label: "绑定载入", kind: "structured" },
    {
      key: "hqfw",
      label: "获取范围",
      kind: "multi-select",
      options: [
        { value: "1", label: "人" },
        { value: "2", label: "部门" },
        { value: "3", label: "权限部门" },
      ],
    },
    { key: "fsfsz", label: "发送方设置", kind: "structured" },
    { key: "jsfsz", label: "接收方设置", kind: "structured" },
    { key: "code", label: "绑定代码", kind: "structured" },
  ],
  zlcck: [
    { key: "connect", label: "连接节点", kind: "structured" },
    { key: "end", label: "结束节点" },
  ],
};

function OriginalFieldControl({
  spec,
  value,
  disabled,
  suggestions,
  onChange,
}: {
  spec: OriginalFieldSpec;
  value: unknown;
  disabled: boolean;
  suggestions?: readonly string[];
  onChange: (value: unknown) => void;
}) {
  const inputClass =
    surfaceClass1;
  if (spec.kind === "structured")
    return (
      <NestedStructuredValueEditor
        value={value ?? []}
        disabled={disabled}
        onChange={onChange}
      />
    );
  if (spec.kind === "boolean")
    return (
      <label className="inline-flex items-center gap-2 text-xs text-foreground">
        <input
          type="checkbox"
          checked={Boolean(value)}
          disabled={disabled}
          onChange={event => onChange(event.target.checked)}
        />
        启用
      </label>
    );
  if (spec.kind === "yes-no")
    return (
      <select
        className={inputClass}
        value={String(value ?? "否")}
        disabled={disabled}
        onChange={event => onChange(event.target.value)}
      >
        <option value="否">否</option>
        <option value="是">是</option>
      </select>
    );
  if (spec.kind === "select")
    return (
      <select
        className={inputClass}
        value={String(value ?? "")}
        disabled={disabled}
        onChange={event => onChange(event.target.value)}
      >
        {(spec.options ?? []).map(option => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    );
  if (spec.kind === "multi-select") {
    const selected = new Set(Array.isArray(value) ? value.map(String) : []);
    return (
      <div className="grid gap-1 rounded border border-border bg-card p-2">
        {(spec.options ?? []).map(option => (
          <label
            key={option.value}
            className="inline-flex items-center gap-2 text-xs font-normal text-foreground"
          >
            <input
              type="checkbox"
              checked={selected.has(option.value)}
              disabled={disabled}
              onChange={event => {
                const next = new Set(selected);
                event.target.checked
                  ? next.add(option.value)
                  : next.delete(option.value);
                onChange(Array.from(next));
              }}
            />
            {option.label}
          </label>
        ))}
      </div>
    );
  }
  return (
    <DataflowColumnInput
      className={inputClass}
      type={spec.kind === "number" ? "number" : "text"}
      min={spec.min}
      max={spec.max}
      value={String(value ?? "")}
      disabled={disabled}
      suggestions={suggestions}
      onChange={event =>
        onChange(
          spec.kind === "number"
            ? structuredValue(event.target.value)
            : event.target.value
        )
      }
    />
  );
}

function OriginalObjectEditor({
  fieldKey,
  value,
  disabled,
  onChange,
}: {
  fieldKey: string;
  value: unknown;
  disabled: boolean;
  onChange: (value: unknown) => void;
}) {
  const specs = ORIGINAL_OBJECT_FIELD_SPECS[fieldKey];
  const isArrayOfObjects = fieldKey === "jdgycz" && Array.isArray(value);
  const record = (() => {
    if (isArrayOfObjects) {
      const merged: NodeConfig = {};
      for (const item of value as any[])
        if (item && typeof item === "object") Object.assign(merged, item);
      return merged;
    }
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as NodeConfig)
      : {};
  })();
  const emitChange = (next: NodeConfig) => {
    if (isArrayOfObjects) {
      const entries = Object.entries(next).filter(
        ([, v]) => v !== undefined && v !== "" && v !== "否" && v !== false
      );
      onChange(entries.map(([k, v]) => ({ [k]: v })));
    } else {
      onChange(next);
    }
  };
  const knownKeys = new Set(specs.map(spec => spec.key));
  const extras = Object.fromEntries(
    Object.entries(record).filter(([key]) => !knownKeys.has(key))
  );
  const visibleSpecs = specs.filter(spec => {
    if (
      fieldKey === "bdcz" &&
      ["hqhqsz", "xzdfhq", "hqtgbfb"].includes(spec.key)
    )
      return false;
    if (spec.key === "hqtgbfb" && record["hqhqsz"] !== "andSignFor")
      return false;
    if (
      (spec.key === "zdbj" || spec.key === "tsbjsyzlc") &&
      record["bj"] !== "是" &&
      record["bj"] !== true
    )
      return false;
    return true;
  });
  return (
    <div className="grid gap-2">
      {visibleSpecs.map(spec => (
        <label
          key={spec.key}
          className={canvasCompactLabelClass}
        >
          <span>{spec.label}</span>
          <OriginalFieldControl
            spec={spec}
            value={record[spec.key]}
            disabled={disabled}
            onChange={next => emitChange({ ...record, [spec.key]: next })}
          />
          {spec.help && (
            <span className={"aiflow-type-body font-normal " + mutedToneClass}>
              {spec.help}
            </span>
          )}
        </label>
      ))}
      {Object.keys(extras).length > 0 && (
        <details data-canvas-compat-fields="">
            <summary>原版扩展字段</summary>
          <NestedStructuredValueEditor
            value={extras}
            disabled={disabled}
            onChange={next => {
              const known = Object.fromEntries(
                specs
                  .filter(spec => record[spec.key] !== undefined)
                  .map(spec => [spec.key, record[spec.key]])
              );
              emitChange({
                ...known,
                ...(next && typeof next === "object" && !Array.isArray(next)
                  ? (next as NodeConfig)
                  : {}),
              });
            }}
          />
          </details>
      )}
    </div>
  );
}

function StructuredValueEditor({
  field,
  nodeKind,
  value,
  inputColumns,
  disabled,
  routeNavigation,
  participantRouting,
  onChange,
}: {
  field: FlowNodeDefinition["fields"][number];
  nodeKind?: NodeKind;
  value: unknown;
  inputColumns?: readonly string[];
  disabled: boolean;
  routeNavigation?: RouteNavigation;
  participantRouting?: ParticipantRoutingEditorContext;
  onChange: (value: unknown) => void;
}) {
  const allowReferences = usesNodeValueReferences(nodeKind, field.key) || field.kind === "template";
  const wholeValueReference = ["restJsonParam", "body", "input", "resultTemplate", "left", "right"].includes(field.key);
  if (allowReferences && typeof value === "string" && /^[\[{]/.test(value.trim()) && !value.trim().startsWith("{{")) {
    try { const parsed = JSON.parse(value); if (parsed && typeof parsed === "object") value = parsed; } catch { /* Keep text bodies losslessly. */ }
  }
  const isList = Array.isArray(value);
  const list: unknown[] = Array.isArray(value) ? value : [];
  const editorKey = dataFieldEditorKey(nodeKind, field.key);
  const isSpecializedList =
    isList &&
    (["fields", "restHeaderParam", "restGetBodyParam"].includes(
      field.key
    ) ||
      Boolean(
        ORIGINAL_LIST_ITEM_SPECS[editorKey] ||
          DATA_FIELD_EDITOR_PROFILES[editorKey]
      ));
  const updateList = (next: unknown[]) => onChange(next);
  const newListItem =
    newDataFieldItem(editorKey) ??
    (field.key === "fields"
        ? { key: "field", label: "字段名称", type: "text", required: false }
        : ["restHeaderParam", "restGetBodyParam"].includes(field.key)
          ? { key: "", value: "" }
          : field.key === "lysz"
            ? {
                routerRuleId: "",
                routerRuleName: "",
                routerRulePriority: 1,
                mbjd: "",
                tjsz: [],
                code: [],
              }
            : field.key === "qxkz"
              ? {
                  qxid: "",
                  qxmc: "",
                  qxzr: [],
                  glljsz: "",
                  fsfsz: [],
                  jsfsz: [],
                  code: "",
                }
              : field.key === "bddx"
                ? {
                    bdid: "",
                    bdmc: "",
                    bdzr: [],
                    hqfw: [],
                    fsfsz: [],
                    jsfsz: [],
                    code: "",
                  }
                : field.key === "ywcz"
                  ? { czid: "", czmc: "" }
                  : field.key === "zlcck"
                    ? { connect: { id: "", text: "", yId: "" }, end: "" }
                    : "");
  const originalObject = ORIGINAL_OBJECT_FIELD_SPECS[field.key];
  const routeList = isList && field.key === "routes";
  return (
    <fieldset data-route-rules={routeList ? "" : undefined} className="grid gap-2 rounded-md border border-border bg-muted p-2.5">
      <legend className={routeList ? "route-list-title aiflow-type-dialog-title" : "px-1 text-xs font-semibold text-foreground"}>
        {routeList ? <span className="route-title-line">
          <GitBranch className="route-title-icon" aria-hidden="true"/>
          <span>{field.label}{field.required && <i className="route-required">*</i>}</span>
          <small>{list.length} 条分支</small>
        </span> : <>{field.required && <i className="mr-1 not-italic text-red-500">*</i>}{field.label}</>}
      </legend>
      {routeList ? (
        <RouteListEditor items={list} disabled={disabled} navigation={routeNavigation}
          context={participantRouting} onChange={updateList} />
      ) : isDataflowFieldList(nodeKind, field.key) ? (
        <DataflowFieldListEditor
          value={value}
          disabled={disabled}
          label={field.label}
          suggestions={nodeKind && ["map", "aggregate", "deduplicate"].includes(nodeKind) ? inputColumns : undefined}
          onChange={onChange}
        />
      ) : isSpecializedList ? (
        <div className="grid gap-2">
          {list.map((item, index) => (
            <StructuredListRow
              key={field.key + "-" + index}
              fieldKey={editorKey}
              item={item}
              disabled={disabled}
              inputColumns={inputColumns}
              onChange={next =>
                updateList(
                  list.map((current, itemIndex) =>
                    itemIndex === index ? next : current
                  )
                )
              }
              onRemove={() =>
                updateList(list.filter((_, itemIndex) => itemIndex !== index))
              }
            />
          ))}
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="w-fit text-xs"
            disabled={disabled}
            onClick={() => updateList([...list, newListItem])}
          >
            <Plus size={13} />
            添加一项
          </Button>
        </div>
      ) : originalObject ? (
        <OriginalObjectEditor
          fieldKey={field.key}
          value={value}
          disabled={disabled}
          onChange={onChange}
        />
      ) : (
        <NestedStructuredValueEditor
          value={value}
          disabled={disabled}
          allowReferences={allowReferences}
          label={field.label}
          onChange={onChange}
        />
      )}
      <FieldHelp
        help={field.help.replace(/JSON (对象|数组|标量)/g, "结构化字段")}
      />
      {allowReferences && wholeValueReference && value !== null && typeof value === "object" && <details className="node-value-replace"><summary>用流程数据替换整组字段</summary><p className="node-value-hint">选择后将替换上方整组配置，可用画布“撤销”恢复。</p><NodeValueEditor referenceOnly value="" disabled={disabled} label={`${field.label}整体`} onChange={onChange}/></details>}
      {allowReferences && wholeValueReference && (value === null || typeof value !== "object") && <div className="node-value-actions"><button type="button" disabled={disabled} onClick={() => onChange({})}>改为逐项填写字段</button>{field.key !== "input" && <button type="button" disabled={disabled} onClick={() => onChange([])}>改为列表</button>}</div>}
    </fieldset>
  );
}

export type RouteNavigation = {
  connections: Record<string, Array<{ id: string; name: string }>>;
  names: Record<string, string>;
  activeEdgeId: string | null;
  fallback?: string;
  locate: (edgeId: string | null) => void;
};

function routeDestination(rule: NormalizedRouterRule, navigation?: RouteNavigation) {
  const names = navigation?.connections[rule.handle]?.map(target => target.name);
  if (names?.length) return names.join("、");
  return rule.targetNodeId
    ? `${navigation?.names[rule.targetNodeId] || rule.targetNodeId}（未连线）`
    : "未连线";
}

function RouteDestination({ name }: { name: string }) {
  return <small className="route-destination">
    <span>流向 {name}</span>
  </small>;
}

function RouteConnections({ handle, destination, navigation }: {
  handle: string; destination: string; navigation?: RouteNavigation;
}) {
  const targets = navigation?.connections[handle] ?? [];
  return <section aria-label="流向节点" className="grid gap-1">
    {targets.length ? targets.map(target => (
      <button type="button" key={target.id} className="route-connection"
        aria-pressed={navigation?.activeEdgeId === target.id}
        aria-label={`在画布定位：${target.name}`}
        onClick={() => navigation?.locate(target.id)}>
        <GitBranch size={15} aria-hidden="true"/><span>{target.name}</span><small>{navigation?.activeEdgeId === target.id ? "已定位" : "定位"}</small>
      </button>
    )) : <span className="aiflow-type-control text-muted-foreground">{destination}</span>}
  </section>;
}

function RouteListEditor({ items, disabled, navigation, context, onChange }: {
  items: unknown[]; disabled: boolean; navigation?: RouteNavigation;
  context?: ParticipantRoutingEditorContext; onChange: (items: unknown[]) => void;
}) {
  const [selection, select] = useState<{ handle: string; proposed?: string; index: number } | null>(null);
  const focus = useRuleNavigationFocus();
  function openBranch(handle: string, index: number) {
    focus.pending.current = "back";
    select({ handle, index });
    navigation?.locate(navigation.connections[handle]?.[0]?.id ?? null);
  }
  function showList(target: number | "add") {
    focus.pending.current = target;
    select(null);
    navigation?.locate(null);
  }
  const rows = items.map((item, index) => ({ rule: normalizeReferenceRouterRule(item, index, navigation?.fallback), index }))
    .sort((a, b) => compareRouterRulePriority(a.rule, b.rule));
  const active = selection && (rows.find(row => row.index === selection.index &&
    (row.rule.handle === selection.handle || row.rule.handle === selection.proposed))
    ?? rows.find(row => row.rule.handle === selection.handle));
  if (active) {
    const { rule, index } = active;
    return <section className="grid min-w-0 gap-3" data-route-detail="" aria-label="分支详情">
      <header className="rule-context" data-route-branch-settings="">
        <button type="button" className="rule-link" ref={focus.buttonRef("back")} onClick={() => showList(index)}>全部分支（{items.length}）</button>
      </header>
      <RouteRuleFields key={index} rule={rule} item={items[index]} disabled={disabled}
        participantRouting={context} navigation={navigation}
        onChange={next => {
          select({ handle: rule.handle, proposed: normalizeReferenceRouterRule(next, index).handle, index });
          onChange(items.map((original, i) => i === index ? next : original));
        }}
        onRemove={() => { showList(items.length > 1 ? Math.min(index, items.length - 2) : "add"); onChange(items.filter((_, i) => i !== index)); }} />
    </section>;
  }
  const defaultRows = rows.filter(row => row.rule.isDefault);
  const fallback = navigation?.fallback;
  const rowButton = ({ rule, index }: (typeof rows)[number]) => (
    <button type="button" key={index} className="rule-list-item" ref={focus.buttonRef(index)} onClick={() => openBranch(rule.handle, index)}>
      <span>
        <span className="route-row-header">
          <strong>{rule.name}</strong>
          {!rule.isDefault && <small>优先级 {rule.priority}</small>}
        </span>
        <RouteDestination name={routeDestination(rule, navigation)}/>
      </span>
    </button>
  );
  return <div className="grid gap-2">
    <p className="node-value-hint">按优先级从高到低排列</p>
    <div className="rule-list" aria-label="按优先级排列的分支">
      {rows.filter(row => !row.rule.isDefault).map(rowButton)}
    </div>
    {(defaultRows.length > 0 || fallback) && <section aria-label="默认分支" className="grid gap-1">
      <h3 className="rule-heading">默认分支</h3>
      {defaultRows.length > 0 ? <div className="rule-list">{defaultRows.map(rowButton)}</div> :
        <RouteConnections handle={fallback ?? "default"} destination="未连线" navigation={navigation}/>}
    </section>}
    <Button type="button" size="sm" variant="outline" className="w-fit" disabled={disabled} ref={focus.buttonRef("add")}
      onClick={() => {
        const handles = new Set(rows.map(row => row.rule.handle));
        let id = items.length + 1;
        while (handles.has(`route-${id}`)) id++;
        const handle = `route-${id}`;
        openBranch(handle, items.length);
        onChange([...items, { handle, label: "新分支", condition: { left: "{{input.value}}", operator: "equals", right: "" } }]);
      }}><Plus size={14}/> 添加分支</Button>
  </div>;
}

function RouteRuleFields({ rule, item, disabled, participantRouting, navigation, onChange, onRemove }: {
  rule: NormalizedRouterRule;
  item: unknown;
  disabled: boolean;
  participantRouting?: ParticipantRoutingEditorContext;
  navigation?: RouteNavigation;
  onChange: (value: unknown) => void;
  onRemove: () => void;
}) {
  const [editing, setEditing] = useState<"data" | "identity" | null>(null);
  const focus = useRuleNavigationFocus();
  const wrapper = item && typeof item === "object" ? item as NodeConfig : {};
  const wrapped = !!wrapper.route && typeof wrapper.route === "object" && Object.keys(wrapper.route).length > 0;
  const route = wrapped ? wrapper.route as NodeConfig : wrapper;
  const save = (next: NodeConfig) => onChange(wrapped ? { ...wrapper, route: next } : next);
  const condition = route.condition && typeof route.condition === "object" ? route.condition as NodeConfig : {};
  const roleKeys = Array.isArray(route.roleKeys) ? route.roleKeys.map(String) : rule.roleKeys;
  const inheritsCondition = wrapped && route.participantCondition == null && wrapper.participantCondition !== undefined;
  const arrayField = ["conditions", "tjsz"].find(key => Array.isArray(route[key]) || Array.isArray(wrapper[key]));
  const arrayInWrapper = arrayField && !Array.isArray(route[arrayField]);
  function openCondition(type: "data" | "identity") {
    focus.pending.current = "back";
    setEditing(type);
  }
  return <div className="grid min-w-0 gap-3">
    <div className="route-branch-settings" data-route-branch-settings="">
      <label className={canvasFieldLabelClass}>
        分支名称
        <textarea className="route-name" rows={2} value={String(route.routerRuleName ?? route.label ?? rule.name)}
          disabled={disabled} onChange={event => save({ ...route, label: event.target.value,
            ...(route.routerRuleName !== undefined && { routerRuleName: event.target.value }) })}/>
      </label>
      <label className={canvasFieldLabelClass}>
        优先级
        <input type="number" step="any" className={surfaceClass1}
          value={String(route.routerRulePriority ?? route.priority ?? rule.priority)}
          disabled={disabled} onChange={event => {
            const priority = event.target.value === "" ? "" : Number(event.target.value);
            const next = { ...route, priority, routerRulePriority: priority, isDefault: priority === -1 };
            if (wrapped && wrapper.isDefault !== undefined)
              onChange({ ...wrapper, isDefault: next.isDefault, route: next });
            else save(next);
          }}/>
      </label>
      <p className="node-value-hint route-wide">
        {rule.isDefault ? "默认分支在其他规则均未命中时使用。" : "数值越大越优先。-1 设为默认分支。"}
      </p>
      <div className="route-wide grid gap-1">
        <h4 className="rule-heading">流向节点</h4>
        <RouteConnections handle={rule.handle} destination={routeDestination(rule, navigation)} navigation={navigation}/>
      </div>
    </div>
    {!rule.isDefault && <section data-route-rule-conditions="" className="route-conditions" aria-label="命中条件">
      <h4 className="rule-heading" data-route-condition-overview="">命中条件</h4>
      {participantRouting && <ParticipantRouteConditionEditor
        value={rule.participantCondition} context={participantRouting} disabled={disabled}
        onChange={participantCondition => inheritsCondition
          ? onChange({ ...wrapper, participantCondition })
          : save({ ...route, participantCondition })}
      />}
      <div className="grid gap-2" data-route-condition-overview="">
        {rule.roleKeys.length > 0 && rule.conditions.length > 0 && <p className="node-value-hint">
          {rule.relation === "or" ? "流程身份与数据条件满足其中一类即可。" : "流程身份与数据条件都要满足。"}
        </p>}
        {(["identity", "data"] as const).map(type => {
          const label = type === "identity" ? "流程身份" : "数据条件";
          const values = type === "identity" ? rule.roleKeys : rule.conditions.map(item =>
            conditionText({ ...item, kind: "data" }, navigation?.names ?? {}));
          return <button type="button" key={type} ref={focus.buttonRef(type)} onClick={() => openCondition(type)}
            className={values.length ? "rule-list rule-list-item" : "rule-link"} disabled={disabled && !values.length}>
            {values.length ? <span><strong>{label}</strong><small>{values.join(" · ")}</small></span> : `添加${label}`}
          </button>;
        })}
      </div>
      {editing && <section className="grid gap-3" data-route-condition-edit="">
        <button type="button" ref={focus.buttonRef("back")} className="rule-link" onClick={() => {
          focus.pending.current = editing;
          setEditing(null);
        }}>‹ 返回分支条件</button>
        {editing === "identity" ? <label className={canvasFieldLabelClass}>
          流程身份（逗号分隔）
          <input className={surfaceClass1} value={roleKeys.join(", ")} disabled={disabled}
            onChange={event => save({ ...route, roleKeys: event.target.value.split(",").map(value => value.trim()).filter(Boolean) })}/>
        </label> : <>
          <h4 className="rule-heading">数据条件</h4>
          {arrayField && !Object.keys(condition).length ? <NestedStructuredValueEditor
            label="数据条件" disabled={disabled} allowReferences value={arrayInWrapper ? wrapper[arrayField] : route[arrayField]}
            onChange={next => arrayInWrapper ? onChange({ ...wrapper, [arrayField]: next }) : save({ ...route, [arrayField]: next })}/>
          : <div data-config-condition="" className="grid min-w-0 gap-3">
            <NodeValueEditor value={condition.left ?? ""} disabled={disabled} label="待判断的数据"
              onChange={left => save({ ...route, condition: { ...condition, left } })}/>
            <label className={canvasFieldLabelClass}>比较方式
              <select className={surfaceClass1} value={String(condition.operator ?? "equals")} disabled={disabled}
                onChange={event => save({ ...route, condition: { ...condition, operator: event.target.value } })}>
                <option value="equals">等于</option>
                <option value="notEquals">不等于</option>
                <option value="contains">包含</option>
                <option value="exists">存在</option>
                <option value="greaterThan">大于</option>
                <option value="lessThan">小于</option>
              </select>
            </label>
            {condition.operator !== "exists" && <NodeValueEditor value={condition.right ?? ""} disabled={disabled} label="比较值"
              onChange={right => save({ ...route, condition: { ...condition, right } })}/>}
          </div>}
        </>}
      </section>}
    </section>}
    <div className="grid gap-2" data-route-branch-settings="">
      <ConfigDisclosure title="高级设置">
        <label className={canvasFieldLabelClass}>
          连线标识
          <input className={surfaceClass1} value={String(route.handle ?? "")} disabled={disabled}
            onChange={event => save({ ...route, handle: event.target.value })}/>
        </label>
      </ConfigDisclosure>
      <button type="button" className="rule-link rule-remove" disabled={disabled} onClick={onRemove} aria-label="删除此分支">
        <Trash2 size={14}/> 删除此分支
      </button>
    </div>
  </div>;
}

function StructuredListRow({
  fieldKey,
  item,
  disabled,
  inputColumns,
  onChange,
  onRemove,
}: {
  fieldKey: string;
  item: unknown;
  disabled: boolean;
  inputColumns?: readonly string[];
  onChange: (value: unknown) => void;
  onRemove: () => void;
}) {
  const valueSources = useContext(NodeValueSources);
  const inputClass =
    surfaceClass1;
  const originalSpecs =
    DATA_FIELD_EDITOR_PROFILES[fieldKey]?.fields ??
    ORIGINAL_LIST_ITEM_SPECS[fieldKey];
  if (originalSpecs) {
    const record =
      fieldKey === "data_sort" && typeof item === "string"
        ? { field: item, direction: "asc" }
        : item && typeof item === "object" && !Array.isArray(item)
          ? (item as NodeConfig)
          : {};
    const knownKeys = new Set(originalSpecs.map(spec => spec.key));
    const extras = Object.fromEntries(
      Object.entries(record).filter(([key]) => !knownKeys.has(key))
    );
    return (
      <div className="grid gap-2 rounded border border-border bg-card p-2">
        <div className="flex items-center justify-between">
          <span className={"aiflow-type-control font-semibold " + mutedToneClass}>
            {!DATA_FIELD_EDITOR_PROFILES[fieldKey] && "原版"}
            {DATA_FIELD_EDITOR_PROFILES[fieldKey]?.label ??
              (fieldKey === "lysz"
                ? "路由"
                : fieldKey === "qxkz"
                  ? "权限"
                  : fieldKey === "bddx"
                    ? "绑定对象"
                    : fieldKey === "ywcz"
                      ? "业务操作"
                      : "子流程出口")}
            配置
          </span>
          <button
            type="button"
            className={canvasRemoveClass}
            disabled={disabled}
            onClick={onRemove}
            aria-label={
              DATA_FIELD_EDITOR_PROFILES[fieldKey]
                ? "删除数据字段"
                : "删除原版配置项"
            }
          >
            <Trash2 size={14} />
          </button>
        </div>
        {originalSpecs.map(spec => fieldKey === "data_derive" && spec.key === "expression" ? (
          <div key={spec.key} className={canvasCompactLabelClass}>
            <NodeValueSources.Provider value={[{ key: "", label: "当前行数据", fields: valueSources.find(source => source.key === "input")?.fields ?? [], hint: "选择当前记录中的字段。" }]}>
              <DerivedValueEditor record={record} disabled={disabled} onChange={onChange} />
            </NodeValueSources.Provider>
          </div>
        ) : (
          <label
            key={spec.key}
            className={canvasCompactLabelClass}
          >
            <span>{spec.label}</span>
            <OriginalFieldControl
              spec={spec}
              value={
                fieldKey === "data_sort" && spec.key === "direction"
                  ? String(record[spec.key] ?? record.order ?? "asc").toLowerCase()
                  : record[spec.key]
              }
              disabled={disabled}
              suggestions={"fromInput" in spec && spec.fromInput ? inputColumns : undefined}
              onChange={next => onChange(updateDataFieldItem(fieldKey, record, spec.key, next))}
            />
          </label>
        ))}
        {Object.keys(extras).length > 0 && (
          <details data-canvas-compat-fields="">
            <summary>原版扩展字段</summary>
            <NestedStructuredValueEditor
              value={extras}
              disabled={disabled}
              onChange={next => {
                const known = Object.fromEntries(
                  originalSpecs
                    .filter(spec => record[spec.key] !== undefined)
                    .map(spec => [spec.key, record[spec.key]])
                );
                onChange({
                  ...known,
                  ...(next && typeof next === "object" && !Array.isArray(next)
                    ? (next as NodeConfig)
                    : {}),
                });
              }}
            />
          </details>
        )}
      </div>
    );
  }
  if (fieldKey === "fields") {
    const itemField =
      item && typeof item === "object" ? (item as NodeConfig) : {};
    return (
      <div data-config-legacy-field="" className="grid grid-cols-[1fr_1fr_100px_auto_auto] items-center gap-2 rounded border border-border bg-card p-2">
        <input
          className={inputClass}
          placeholder="字段标识"
          value={String(itemField.key ?? "")}
          disabled={disabled}
          onChange={event =>
            onChange({ ...itemField, key: event.target.value })
          }
        />
        <input
          className={inputClass}
          placeholder="显示名称"
          value={String(itemField.label ?? "")}
          disabled={disabled}
          onChange={event =>
            onChange({ ...itemField, label: event.target.value })
          }
        />
        <select
          className={inputClass}
          value={String(itemField.type ?? "text")}
          disabled={disabled}
          onChange={event =>
            onChange({ ...itemField, type: event.target.value })
          }
        >
          <option value="text">文本</option>
          <option value="number">数字</option>
          <option value="date">日期</option>
          <option value="select">选项</option>
        </select>
        <label className={"aiflow-type-control flex items-center gap-1 " + mutedToneClass}>
          <input
            type="checkbox"
            checked={Boolean(itemField.required)}
            disabled={disabled}
            onChange={event =>
              onChange({ ...itemField, required: event.target.checked })
            }
          />
          必填
        </label>
        <button
          type="button"
          className={canvasRemoveClass}
          disabled={disabled}
          onClick={onRemove}
          aria-label="删除表单字段"
        >
          <Trash2 size={14} />
        </button>
      </div>
    );
  }
  if (["restHeaderParam", "restGetBodyParam"].includes(fieldKey)) {
    const pair = item && typeof item === "object" ? (item as NodeConfig) : {};
    const label = fieldKey === "restHeaderParam" ? "请求头" : "查询参数";
    return (
      <div data-config-pair="" className="grid grid-cols-[minmax(88px,.8fr)_minmax(0,1.2fr)_auto] gap-2">
        <input
          className={inputClass}
          placeholder={`${label}名称`}
          value={String(pair.key ?? "")}
          disabled={disabled}
          aria-label={`${label}名称`}
          onChange={event => onChange({ ...pair, key: event.target.value })}
        />
        <NodeValueEditor value={pair.value ?? ""} disabled={disabled} label={`${label}值`} onChange={value => onChange({ ...pair, value })}/>
        <button
          type="button"
          className={canvasRemoveClass}
          disabled={disabled}
          onClick={onRemove}
          aria-label={`删除${label}`}
        >
          <Trash2 size={14} />
        </button>
      </div>
    );
  }
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-2">
      <input
        className={inputClass}
        value={String(item ?? "")}
        disabled={disabled}
        onChange={event => onChange(structuredValue(event.target.value))}
      />
      <button
        type="button"
        className={canvasRemoveClass}
        disabled={disabled}
        onClick={onRemove}
        aria-label="删除列表项"
      >
        <Trash2 size={14} />
      </button>
    </div>
  );
}

function FieldHelp({ help }: { help: string }) {
  return <p data-config-help="" className={canvasBodyHelpClass}>{help}</p>;
}

type ConfigField = FlowNodeDefinition["fields"][number];
type ConfigGroup = { label: string; keys: string[] };

const CONFIG_GROUPS: Partial<Record<NodeKind, ConfigGroup[]>> = {
  condition: [
    { label: "判断规则", keys: ["left", "operator", "right"] },
    { label: "分支代号", keys: ["trueHandle", "falseHandle"] },
  ],
  rest: SERVICE_NODE_CONFIG_GROUPS,
  method: SERVICE_NODE_CONFIG_GROUPS,
  join: [
    {
      label: "输入数据",
      keys: ["leftInputNodeId", "rightInputNodeId"],
    },
    {
      label: "关联条件",
      keys: ["kind", "leftKeys", "rightKeys"],
    },
  ],
  http: [
    {
      label: "请求配置",
      keys: ["endpointRef", "secretRef", "url", "method", "headers", "body"],
    },
    {
      label: "超时与重试",
      keys: ["timeout", "retryMaxAttempts", "retryBaseDelayMs"],
    },
    {
      label: "写入与流量控制",
      keys: [
        "writeSafety",
        "compensationNodeId",
        "circuitFailureThreshold",
        "circuitResetMs",
        "concurrencyKey",
        "concurrencyLimit",
      ],
    },
  ],
  llm: [
    {
      label: "模型与提示词",
      keys: ["model", "systemPrompt", "prompt"],
    },
    {
      label: "输出与失败处理",
      keys: ["maxTokens", "outputSchema", "timeoutMs", "failureHandle"],
    },
    {
      label: "数据与成本控制",
      keys: ["governance"],
    },
  ],
  state: [
    {
      label: "基础状态",
      keys: ["nodeDh", "jdmc", "stateType", "stateColor"],
    },
    {
      label: "人员与操作",
      keys: ["bdjs", "jdgycz", "ywcz"],
    },
    {
      label: "状态显示",
      keys: ["flowStatus", "bdym"],
    },
  ],
  operate: OPERATE_CONFIG_GROUPS,
  router: [
    {
      label: "分支规则",
      keys: ["routes"],
    },
    {
      label: "基础信息",
      keys: ["nodeDh", "lymc", "defaultRoute", "gbms", "parallelJoinNodeId"],
    },
    {
      label: "已有旧规则",
      keys: ["lysz"],
    },
  ],
  subflow: [
    {
      label: "调用配置",
      keys: ["subflowId", "input", "executionMode"],
    },
  ],
};

export function configFieldGroups(
  kind: NodeKind,
  fields: ConfigField[],
  config: NodeConfig
) {
  if (kind === "operate") fields = operateParticipantFields(fields, config);
  if (
    kind === "router" &&
    !normalizeReferenceRouterConfig(config).broadcast &&
    !config.parallelJoinNodeId
  )
    fields = fields.filter(field => field.key !== "parallelJoinNodeId");
  const definitions = CONFIG_GROUPS[kind];
  if (!definitions)
    return [
      {
        label: "节点配置",
        fields,
      },
    ];
  const byKey = new Map(fields.map(field => [field.key, field]));
  const groups = definitions.map(group => ({
    ...group,
    fields: group.keys
      .map(key => byKey.get(key))
      .filter((field): field is ConfigField => Boolean(field)),
  })).filter(group => group.fields.length > 0);
  const groupedKeys = new Set(definitions.flatMap(group => group.keys));
  const remaining = fields.filter(field => !groupedKeys.has(field.key));
  return remaining.length
    ? [
        ...groups,
        {
          label: "其他设置",
          keys: [],
          fields: remaining,
        },
      ]
    : groups;
}
