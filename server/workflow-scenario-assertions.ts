import type {
  WorkflowScenarioAssertion,
  WorkflowScenarioAssertionResult,
  WorkflowScenarioFacts,
} from "../shared/workflow-scenario";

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
