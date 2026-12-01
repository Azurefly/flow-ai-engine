import { filterOperators } from "@shared/dataflow-filter";

type Profile = {
  label: string;
  initial: Record<string, unknown>;
  fields: Array<{
    key: string;
    label: string;
    fromInput?: boolean;
    kind?: "select";
    options?: Array<{ value: string; label: string }>;
  }>;
};
export const DATA_FIELD_EDITOR_PROFILES: Record<string, Profile> = {
  additionalConditions: {
    label: "筛选条件",
    initial: { field: "", operator: "equals", value: "" },
    fields: [{ key: "field", label: "字段", fromInput: true }, { key: "operator", label: "比较方式", kind: "select", options: filterOperators }, { key: "value", label: "比较值" }],
  },
  data_project: {
    label: "投影字段",
    initial: { source: "", target: "" },
    fields: [
      { key: "source", label: "输入字段", fromInput: true },
      { key: "target", label: "输出字段" },
    ],
  },
  data_derive: {
    label: "派生字段",
    initial: { name: "", expression: "" },
    fields: [
      { key: "name", label: "新字段名称" },
      { key: "expression", label: "表达式或固定值" },
    ],
  },
  data_sort: {
    label: "排序字段",
    initial: { field: "", direction: "asc" },
    fields: [
      { key: "field", label: "字段名称", fromInput: true },
      {
        key: "direction",
        label: "排序方向",
        kind: "select",
        options: [
          { value: "asc", label: "升序" },
          { value: "desc", label: "降序" },
        ],
      },
    ],
  },
};
export function dataFieldEditorKey(
  nodeKind: string | undefined,
  fieldKey: string
) {
  const key = `data_${nodeKind}`;
  return fieldKey === "fields" && DATA_FIELD_EDITOR_PROFILES[key]
    ? key
    : fieldKey;
}
export function newDataFieldItem(key: string) {
  const profile = DATA_FIELD_EDITOR_PROFILES[key];
  return profile ? { ...profile.initial } : undefined;
}

/** An explicit direction choice updates an existing legacy alias without dropping metadata. */
export function updateDataFieldItem(
  key: string,
  item: Record<string, unknown>,
  field: string,
  value: unknown
) {
  return {
    ...item,
    [field]: value,
    ...(key === "data_sort" && field === "direction" && "order" in item
      ? { order: value }
      : {}),
  };
}
