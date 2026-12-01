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

  it("业务返回值按路径和类型比较，区分缺失、显式空值与复合内容", () => {
    const checks = [
      { kind: "outputEquals", path: "receipt.resolution", expected: "误报关闭" },
      { kind: "outputEquals", path: "receipt.externalId", expected: "001" },
      { kind: "outputEquals", path: "receipt.externalId", expected: 1 },
      { kind: "outputEquals", path: "receipt.reason", expected: null },
      { kind: "outputEquals", path: "receipt.missing", expected: null },
      { kind: "outputEquals", path: "receipt", expected: null },
      { kind: "outputEquals", path: "receipt.toString", expected: null },
    ] as const;
    const output = { receipt: { resolution: "已关闭", externalId: "001", reason: null } };
    const results = evaluateWorkflowScenario([...checks], { ...facts, output });
    expect(results.map(item => [item.passed, item.actual])).toEqual([
      [false, "已关闭"], [true, "001"], [false, "001"], [true, null],
      [false, "结果字段不存在"], [false, "结果字段不是可比较的单值"], [false, "结果字段不存在"],
    ]);
    expect(evaluateWorkflowScenario([checks[1]], { ...facts, status: "failed", output })[0].passed).toBe(false);
  });

  it("只累计目标办理节点已经完成的指定动作", () => {
    const checks = [
      { kind: "taskOutcome", nodeId: "review", outcome: "falseAlarm", count: 1 },
      { kind: "taskOutcome", nodeId: "review", outcome: "rejected", count: 0 },
    ] as const;
    const tasks = [
      { ...facts.tasks[0], outcome: "falseAlarm" },
      { ...facts.tasks[1], outcome: "falseAlarm" },
      { ...facts.tasks[1], id: "other", nodeId: "otherReview", outcome: "falseAlarm" },
    ];
    expect(evaluateWorkflowScenario([...checks], { ...facts, tasks }).map(item => [item.passed, item.actual]))
      .toEqual([[true, 1], [true, 0]]);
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
