export const filterOperators = [
  { value: "equals", label: "等于" },
  { value: "notEquals", label: "不等于" },
  { value: "contains", label: "包含" },
  { value: "greaterThan", label: "大于" },
  { value: "lessThan", label: "小于" },
  { value: "exists", label: "有值" },
];

export function dataflowFilter(config: Record<string, unknown>) {
  const extra = config.additionalConditions ?? [];
  if (!Array.isArray(extra) || extra.length > 31)
    throw new Error("最多可添加 31 个附加筛选条件。");
  const match = config.match ?? "all";
  if (match !== "all" && match !== "any")
    throw new Error("请选择全部或任一条件成立。");
  const conditions = [
    {
      field: config.filterField,
      operator: config.operator ?? "equals",
      value: config.filterValue,
    },
    ...extra,
  ].map(item => {
    if (!item || typeof item.field !== "string" || !item.field.trim())
      throw new Error("筛选节点必须配置筛选字段。");
    const operator = item.operator ?? "equals";
    if (!filterOperators.some(option => option.value === operator))
      throw new Error("筛选比较符无效。");
    return { field: item.field.trim() as string, operator, value: item.value };
  });
  return (row: Record<string, unknown>) => {
    const test = ({ field, operator, value }: (typeof conditions)[number]) => {
      const actual = row[field];
      switch (operator) {
        case "exists":
          return actual !== undefined && actual !== null;
        case "notEquals":
          return String(actual) !== String(value);
        case "contains":
          return String(actual ?? "").includes(String(value ?? ""));
        case "greaterThan":
          return Number(actual) > Number(value);
        case "lessThan":
          return Number(actual) < Number(value);
        default:
          return String(actual) === String(value);
      }
    };
    return match === "any" ? conditions.some(test) : conditions.every(test);
  };
}
