export type SubflowFlowType = "state" | "control";
const synchronousTypes = new Set(["start", "state", "milestone", "form", "router", "rest", "method", "transform", "condition", "http", "llm", "end"]);
export function isSynchronousSubflowNode(type: string) {
  return synchronousTypes.has(type);
}
export function synchronousSubflowHint(parent: "state" | "control" | "data", nodes?: readonly { type: string }[]) {
  if (nodes?.some(node => !isSynchronousSubflowNode(node.type) ||
      (parent === "control" && node.type === "state") || (parent === "state" && node.type === "milestone")))
    return "此快照含当前父流程无法同步执行的节点，请切换到持久调用并选择已发布流程。";
}

/** Older private subflows were validated as state flows. */
export function readSubflowFlowType(definition: unknown): SubflowFlowType {
  if (
    !definition ||
    typeof definition !== "object" ||
    Array.isArray(definition)
  )
    return "state";
  const settings = (definition as { settings?: unknown }).settings;
  return settings &&
    typeof settings === "object" &&
    !Array.isArray(settings) &&
    (settings as Record<string, unknown>).subflowFlowType === "control"
    ? "control"
    : "state";
}

export function withSubflowFlowType<
  T extends { settings: Record<string, unknown> },
>(definition: T, flowType: SubflowFlowType): T {
  return {
    ...definition,
    settings: { ...definition.settings, subflowFlowType: flowType },
  };
}
