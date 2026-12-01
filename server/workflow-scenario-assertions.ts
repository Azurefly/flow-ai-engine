import type {
  WorkflowScenarioAssertion,
  WorkflowScenarioAssertionResult,
  WorkflowScenarioFacts,
} from "../shared/workflow-scenario";

function outputField(result: unknown, path: string): unknown {
  let value = result;
  for (const field of path.split(".")) {
    if (!value || typeof value !== "object" || Array.isArray(value) || !Object.hasOwn(value, field))
      return undefined;
    value = (value as Record<string, unknown>)[field];
  }
  return value;
}

export function evaluateWorkflowScenario(
  assertions: WorkflowScenarioAssertion[],
  facts: WorkflowScenarioFacts
): WorkflowScenarioAssertionResult[] {
  return assertions.map(assertion => {
    if (assertion.kind === "runStatus") {
      return { assertion, actual: facts.status, passed: facts.status === assertion.status };
    }
    if (assertion.kind === "failedNode") {
      const actual = facts.failedNodeIds.includes(assertion.nodeId);
      return { assertion, actual, passed: actual };
    }
    if (assertion.kind === "outputEquals") {
      if (facts.status !== "success")
        return { assertion, actual: "运行未成功产出业务结果", passed: false };
      const value = outputField(facts.output, assertion.path);
      if (value === undefined)
        return { assertion, actual: "结果字段不存在", passed: false };
      if (value !== null && typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean")
        return { assertion, actual: "结果字段不是可比较的单值", passed: false };
      const actual = typeof value === "string" && value.length > 1000 ? value.slice(0, 1000) + "…" : value;
      return { assertion, actual, passed: value === assertion.expected };
    }
    if (assertion.kind === "taskOutcome") {
      const actual = facts.tasks.filter(task =>
        task.nodeId === assertion.nodeId && task.status === "completed" && task.outcome === assertion.outcome
      ).length;
      return { assertion, actual, passed: actual === assertion.count };
    }
    if (assertion.kind === "dataRowCount") {
      if (facts.status !== "success" || facts.dataEvidenceError) {
        return { assertion, actual: facts.dataEvidenceError ?? "运行未产出可核对的终点结果", passed: false };
      }
      const fields = Object.entries(assertion.where);
      const totalRows = facts.totalRows ?? facts.rows.length;
      if (fields.length > 0 && totalRows !== facts.rows.length) {
        return { assertion, actual: "无法完整读取结果行", passed: false };
      }
      const actual = fields.length === 0 ? totalRows : facts.rows.filter(row =>
        fields.every(([key, value]) => Object.hasOwn(row, key) && row[key] === value)
      ).length;
      return { assertion, actual, passed: actual === assertion.count };
    }
    const actual = assertion.kind === "nodeVisits"
      ? Object.hasOwn(facts.nodeVisits, assertion.nodeId) ? facts.nodeVisits[assertion.nodeId] : 0
      : facts.tasks.filter(task =>
          task.nodeId === assertion.nodeId &&
          (assertion.userId === undefined || task.userId === assertion.userId) &&
          (assertion.status === undefined || task.status === assertion.status)
        ).length;
    return { assertion, actual, passed: actual === assertion.count };
  });
}
