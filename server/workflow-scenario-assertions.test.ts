import { describe, expect, it } from "vitest";
import { evaluateWorkflowScenario } from "./workflow-scenario-assertions";
import type { WorkflowScenarioFacts } from "../shared/workflow-scenario";

const facts: WorkflowScenarioFacts = {
  status: "success",
  nodeVisits: { priority: 1, default: 1, merge: 1 },
  tasks: [
    { id: "old", nodeId: "review", userId: 101, status: "cancelled" },
    { id: "new", nodeId: "review", userId: 102, status: "completed" },
  ],
  rows: [{ region: "华东", total: 25 }, { region: "华南", total: 45 }],
  failedNodeIds: [],
};

describe("业务场景断言", () => {
  it("成功完成但多执行兜底时判定场景失败", () => {
    const result = evaluateWorkflowScenario([
      { kind: "runStatus", status: "success" },
      { kind: "nodeVisits", nodeId: "priority", count: 1 },
      { kind: "nodeVisits", nodeId: "default", count: 0 },
      { kind: "nodeVisits", nodeId: "merge", count: 1 },
    ], facts);
    expect(result.map(item => [item.passed, item.actual])).toEqual([
      [true, "success"], [true, 1], [false, 1], [true, 1],
    ]);
  });

  it("按业务节点、账号与真实任务状态核对撤回和重派", () => {
    const results = evaluateWorkflowScenario([
      { kind: "taskCount", nodeId: "review", userId: 101, status: "cancelled", count: 1 },
      { kind: "taskCount", nodeId: "review", userId: 102, status: "completed", count: 1 },
      { kind: "taskCount", nodeId: "review", status: "pending", count: 0 },
    ], facts);
    expect(results.every(result => result.passed)).toBe(true);
  });

  it("数据断言使用实际输出和严格字段值，并拒绝不完整的过滤结果", () => {
    const assertions = [
      { kind: "dataRowCount", where: { region: "华东", total: 25 }, count: 1 } as const,
      { kind: "dataRowCount", where: { region: "华东", total: "25" }, count: 1 } as const,
    ];
    expect(evaluateWorkflowScenario(assertions, facts).map(item => item.passed)).toEqual([true, false]);
    expect(evaluateWorkflowScenario(assertions, { ...facts, totalRows: 3 })[0]).toMatchObject({ passed: false });
  });

  it("质量阻断可按失败节点验收，终点未生成时不把零行视为实测结果", () => {
    expect(evaluateWorkflowScenario([
      { kind: "runStatus", status: "failed" },
      { kind: "failedNode", nodeId: "quality" },
      { kind: "dataRowCount", where: {}, count: 0 },
    ], { ...facts, status: "failed", rows: [], failedNodeIds: ["quality"] })
      .map(item => item.passed)).toEqual([true, true, false]);
  });
});
