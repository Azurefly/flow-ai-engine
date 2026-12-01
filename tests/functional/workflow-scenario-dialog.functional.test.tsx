// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import WorkflowScenarioDialog, { WorkflowScenarioReview } from "../../client/src/components/WorkflowScenarioDialog";
import type { WorkflowScenarioAssertion } from "../../shared/workflow-scenario";
import { renderConsole } from "../render-console";

afterEach(cleanup);

const workflowId = "test-alarm-workflow";
const runStatus = { kind: "runStatus", status: "success" } as const;

it("场景表单按显式类型保存返回字段和办理动作，补充引用时保留已有输入", async () => {
  const nodes = [{ id: "review", name: "复核报警", config: { alarm: "{{input.alarmCode}}", zone: "{{input.zone}}" } }];
  let scenarios: Array<{ id: string; name: string; revision: number; input: Record<string, unknown>; assertions: WorkflowScenarioAssertion[] }> = [];
  const save = vi.fn(({ name, input, assertions }) => {
    scenarios = [{ id: "alarm-scenario", name, revision: 1, input, assertions }];
    return { id: "alarm-scenario", revision: 1 };
  });
  renderConsole(<WorkflowScenarioDialog workflowId={workflowId} workflowName="报警处置" isPublished={false}
    draftDirty={false} nodes={nodes} definition={{ nodes }} onClose={() => {}} trigger={null} />, {
    "workflow.scenarioList": () => ({ enabled: true, canRun: true, canEdit: true, flowType: "state", definitionVersion: 4, scenarios, runs: [] }),
    "workflow.scenarioSave": save,
  });

  fireEvent.change(await screen.findByLabelText("场景名称"), { target: { value: "复核退回试跑" } });
  fireEvent.click(screen.getByRole("button", { name: "添加输入字段" }));
  fireEvent.change(screen.getByLabelText("输入字段 1"), { target: { value: "alarmCode" } });
  fireEvent.change(screen.getByLabelText("输入类型 1"), { target: { value: "text" } });
  fireEvent.change(screen.getByLabelText("输入值 1"), { target: { value: "007" } });
  fireEvent.click(screen.getByRole("button", { name: "从流程引用补充输入字段" }));
  expect((screen.getByLabelText("输入字段 2") as HTMLInputElement).value).toBe("zone");
  expect((screen.getByLabelText("输入值 1") as HTMLInputElement).value).toBe("007");
  expect((screen.getByRole("button", { name: "从流程引用补充输入字段" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(screen.getByLabelText("输入值 2"), { target: { value: "东区" } });

  fireEvent.click(screen.getByRole("button", { name: "添加断言" }));
  fireEvent.change(screen.getAllByLabelText("断言类型")[1], { target: { value: "outputEquals" } });
  fireEvent.change(screen.getByLabelText("返回字段路径"), { target: { value: "case..accepted" } });
  fireEvent.change(screen.getByLabelText("预期值类型"), { target: { value: "boolean" } });
  fireEvent.change(screen.getByLabelText("预期值", { exact: true }), { target: { value: "false" } });

  fireEvent.click(screen.getByRole("button", { name: "添加断言" }));
  fireEvent.change(screen.getAllByLabelText("断言类型")[2], { target: { value: "taskOutcome" } });
  fireEvent.change(screen.getByLabelText("目标节点"), { target: { value: "review" } });
  fireEvent.click(screen.getByRole("button", { name: "保存场景" }));
  expect((await screen.findByRole("alert")).textContent).toContain("请输入以点分隔的返回字段路径");
  fireEvent.change(screen.getByLabelText("返回字段路径"), { target: { value: "case.accepted" } });
  fireEvent.click(screen.getByRole("button", { name: "保存场景" }));
  expect(screen.getByRole("alert").textContent).toContain("请填写办理动作编码");
  expect(save).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("办理动作编码"), { target: { value: " returned " } });
  fireEvent.click(screen.getByRole("button", { name: "保存场景" }));

  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  expect(save).toHaveBeenCalledWith(expect.objectContaining({
    workflowId, input: { alarmCode: "007", zone: "东区" },
    assertions: [runStatus, { kind: "outputEquals", path: "case.accepted", expected: false },
      { kind: "taskOutcome", nodeId: "review", outcome: "returned", count: 1 }],
  }));
  fireEvent.click(await screen.findByRole("button", { name: "编辑" }));
  expect((screen.getByLabelText("预期值类型") as HTMLSelectElement).value).toBe("boolean");
  expect((screen.getByLabelText("预期值", { exact: true }) as HTMLInputElement).value).toBe("false");
  expect((screen.getByLabelText("办理动作编码") as HTMLInputElement).value).toBe("returned");
});

it("审核查询指定版本并保留历史运行，同时提示场景已修改或未试跑", async () => {
  const run = { id: "trial-old", scenarioId: "case-old", scenarioName: "误报结案", scenarioRevision: 1,
    definitionVersion: 3, runId: "alarm-instance", status: "failed", runStatus: "success", createdAt: new Date("2026-12-01T00:00:00Z") };
  const list = vi.fn(() => ({ definitionVersion: 8, runs: [run], scenarios: [
    { id: "case-old", name: "误报结案", revision: 2 }, { id: "case-new", name: "正常结案", revision: 1 },
  ] }));
  const { requests } = renderConsole(<WorkflowScenarioReview workflowId={workflowId} version={3} />, {
    "workflow.scenarioList": list,
    "workflow.scenarioReport": () => ({ ...run, childRuns: [], assertions: [
      { assertion: { kind: "outputEquals", path: "resolution", expected: "误报关闭" }, passed: false, actual: "已关闭" },
    ] }),
  });
  const report = await screen.findByRole("region", { name: "试跑报告" });
  expect(list).toHaveBeenCalledWith({ workflowId, definitionVersion: 3 });
  expect(requests).toContainEqual({ path: "workflow.scenarioReport", input: { workflowId, scenarioRunId: run.id } });
  expect(screen.getByText(/场景已修改，需复跑/)).toBeTruthy();
  expect(screen.getByText("正常结案 · 此版本未试跑")).toBeTruthy();
  expect(within(report).getByText(/失败 · 返回字段 resolution = "误报关闭"/)).toBeTruthy();
  expect(within(report).getByText('实际值 "已关闭"')).toBeTruthy();
  expect(within(report).getByText("执行成功")).toBeTruthy();
});
