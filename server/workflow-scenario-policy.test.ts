import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkflowDefinition, WorkflowNode } from "./workflow-compiler";
import {
  assertScenarioSampleRows,
  assertWorkflowScenarioDefinitionSafe,
  assertWorkflowScenarioDraft,
  maxScenarioSampleRows,
  workflowScenarioProjectEnabled,
} from "./workflow-scenario-policy";

function definition(
  type: WorkflowNode["type"],
  config: Record<string, unknown> = {}
): WorkflowDefinition {
  return {
    schemaVersion: 1,
    viewport: { x: 0, y: 0, zoom: 1 },
    settings: {},
    nodes: [
      {
        id: "test-node",
        name: "测试节点",
        type,
        position: { x: 0, y: 0 },
        config,
      },
    ],
    edges: [],
  };
}

afterEach(() => vi.unstubAllEnvs());

describe("场景试跑边界", () => {
  it("默认关闭，只接受显式绑定到同一测试项目的草稿", () => {
    vi.stubEnv("FLOW_WORKFLOW_SCENARIO_PROJECT_ID", "");
    expect(workflowScenarioProjectEnabled("QA")).toBe(false);
    vi.stubEnv("FLOW_WORKFLOW_SCENARIO_PROJECT_ID", " QA ");
    expect(() =>
      assertWorkflowScenarioDraft("QA", { projectId: "QA", status: "draft" })
    ).not.toThrow();
    expect(() =>
      assertWorkflowScenarioDraft("LIVE", {
        projectId: "LIVE",
        status: "draft",
      })
    ).toThrow("独立测试项目");
    expect(() =>
      assertWorkflowScenarioDraft("QA", { projectId: "LIVE", status: "draft" })
    ).toThrow("独立测试项目");
    expect(() =>
      assertWorkflowScenarioDraft("QA", {
        projectId: "QA",
        status: "published",
      })
    ).toThrow("草稿");
    expect(() =>
      assertWorkflowScenarioDraft("QA", {
        projectId: "QA",
        status: "draft",
        archivedAt: "y",
      })
    ).toThrow("草稿");
  });

  it.each([
    "http",
    "rest",
    "method",
    "llm",
    "subflow",
    "message_catch",
  ] as const)("拒绝可运行外部或异步入口节点 %s", type =>
    expect(() =>
      assertWorkflowScenarioDefinitionSafe(definition(type), "control")
    ).toThrow("测试节点")
  );

  it("只允许试跑父流程使用完整固定的持久子流程绑定", () => {
    const pinned = {
      executionMode: "durable_child",
      subflowId: "child-workflow",
      childVersion: 3,
      childPlanHash: "a".repeat(64),
    };
    const parent = { allowDurableChildren: true };
    for (const flowType of ["state", "control"] as const) {
      expect(() =>
        assertWorkflowScenarioDefinitionSafe(definition("subflow", pinned), flowType, parent)
      ).not.toThrow();
      expect(() =>
        assertWorkflowScenarioDefinitionSafe(definition("subflow", pinned), flowType)
      ).toThrow("测试节点");
    }
    expect(() =>
      assertWorkflowScenarioDefinitionSafe(definition("subflow", pinned), "data", parent)
    ).toThrow("测试节点");
    expect(() =>
      assertWorkflowScenarioDefinitionSafe(definition("subflow", { ...pinned, executionMode: "inline" }), "control", parent)
    ).toThrow("测试节点");
    for (const incomplete of [
      { ...pinned, childVersion: undefined },
      { ...pinned, childVersion: 1.5 },
      { ...pinned, childPlanHash: "bad-hash" },
      { ...pinned, subflowId: "  " },
    ]) {
      expect(() =>
        assertWorkflowScenarioDefinitionSafe(definition("subflow", incomplete), "control", parent)
      ).toThrow("固定子流程");
    }
  });

  it("保留状态操作、控制路由、数据内联读取与审计输出，拒绝数据外写和版本化连接器", () => {
    for (const [type, flowType] of [
      ["operate", "state"],
      ["router", "control"],
      ["aggregate", "data"],
    ] as const)
      expect(() =>
        assertWorkflowScenarioDefinitionSafe(definition(type), flowType)
      ).not.toThrow();
    expect(() =>
      assertWorkflowScenarioDefinitionSafe(
        definition("source", { assetId: "inline" }),
        "data"
      )
    ).not.toThrow();
    expect(() =>
      assertWorkflowScenarioDefinitionSafe(
        definition("sink", { writeMode: "audit_only" }),
        "data"
      )
    ).not.toThrow();
    expect(() =>
      assertWorkflowScenarioDefinitionSafe(
        definition("source", { assetId: "remote", connectorVersionId: "v1" }),
        "data"
      )
    ).toThrow("测试节点");
    expect(() =>
      assertWorkflowScenarioDefinitionSafe(
        definition("sink", { writeMode: "receipt" }),
        "data"
      )
    ).toThrow("测试节点");
    expect(() =>
      assertWorkflowScenarioDefinitionSafe(definition("sql"), "data")
    ).toThrow("测试节点");
  });

  it("接受已知上限内的样例行和空样例", () => {
    for (const rows of [
      undefined,
      [],
      Array.from({ length: maxScenarioSampleRows }, () => ({ amount: 5 })),
    ])
      expect(() => assertScenarioSampleRows(rows)).not.toThrow();
    for (const rows of [
      [null],
      [[1]],
      [1],
      "[]",
      Array.from({ length: maxScenarioSampleRows + 1 }, () => ({})),
    ])
      expect(() => assertScenarioSampleRows(rows)).toThrow("对象数组");
  });
});
