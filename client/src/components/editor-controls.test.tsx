// @vitest-environment jsdom
import React, { useState } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { FLOW_NODE_DEFINITIONS } from "@shared/workflow-node-contract";
import { EditorPreflightStatus, type CompileDiagnostic } from "./EditorPreflightStatus";
import { ConfigFieldEditor } from "./WorkflowConfigFields";
import { LlmGovernanceEditor } from "./LlmGovernanceEditor";
import { LlmOutputSchemaEditor } from "./LlmOutputSchemaEditor";
import { Command, CommandInput } from "./ui/command";
import { DataflowResultTable } from "./DataflowResultTable";

afterEach(cleanup);

it("画布自动生成的默认出口显示在默认分支区", () => {
  const field = FLOW_NODE_DEFINITIONS.router.fields.find(item => item.key === "routes")!;
  render(<ConfigFieldEditor field={field} nodeKind="router" fallback={[]} disabled={false} onChange={vi.fn()}
    value={[{ handle: "default", label: "默认", target: "fallback", targetNodeId: "fallback" }]}
    routeNavigation={{ connections: {}, names: {}, fallback: "default", activeEdgeId: null, locate: vi.fn() }} />);
  const fallback = within(screen.getByRole("region", { name: "默认分支" }));
  fireEvent.click(fallback.getByRole("button", { name: /默认/ }));
  expect((screen.getByRole("spinbutton", { name: "优先级" }) as HTMLInputElement).value).toBe("-1");
  expect(screen.queryByRole("region", { name: "命中条件" })).toBeNull();
});

it("预检失败时展开全部诊断，逐条定位连线或节点，并跳过无定位的提示", () => {
  const diagnostics: CompileDiagnostic[] = [
    { code: "GLOBAL", message: "流程需补充配置", location: { kind: "definition" } },
    { code: "EDGE", message: "连线缺少目标", location: { kind: "edge", edgeId: "edge-a" } },
    { code: "NODE", message: "缺少数据源", location: { kind: "node", nodeId: "node-a" } },
  ];
  const focused: unknown[] = [];
  const listener = (event: Event) => focused.push((event as CustomEvent).detail);
  window.addEventListener("flow:focus-node", listener);
  try {
    const test = render(<EditorPreflightStatus check={{ status: "failed" }} diagnostics={diagnostics} graph={{
      nodes: [{ id: "node-a", name: "读取客户订单" }, { id: "node-b", name: "汇总地区订单" }],
      edges: [{ id: "edge-a", sourceNodeId: "node-a", targetNodeId: "node-b" }],
    }} />);
    expect(screen.getByRole("alert").textContent).toContain("共 3 项问题");
    fireEvent.click(screen.getByText("流程预检未通过", { exact: true }));
    expect(screen.getByText("流程需补充配置")).toBeTruthy();
    for (const name of ["定位第一项", "连线 读取客户订单 → 汇总地区订单", "节点 读取客户订单"]) {
      const summary = screen.getByText("流程预检未通过", { exact: true });
      if (!summary.closest("details")!.open) fireEvent.click(summary);
      fireEvent.click(screen.getByRole("button", { name }));
      expect(summary.closest("details")!.open).toBe(false);
    }
    expect(focused).toEqual([
      { edgeId: "edge-a", focusInspector: true },
      { edgeId: "edge-a", focusInspector: true },
      { nodeId: "node-a", focusInspector: true },
    ]);
    test.rerender(<EditorPreflightStatus check={{ status: "passed" }} diagnostics={[]} />);
    expect(screen.getByRole("status").textContent).toBe("流程预检通过");
    test.rerender(<EditorPreflightStatus check={{ status: "failed", message: "服务超时" }} diagnostics={[]} />);
    fireEvent.click(screen.getByText("查看原因"));
    expect(screen.getByText("服务超时")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  } finally { window.removeEventListener("flow:focus-node", listener); }
});

it("切换字段类型、重命名和删除后保持必填字段引用，并保留高级 Schema", () => {
  let current: any;
  function Form() {
    const [value, set] = useState<unknown>();
    current = value;
    return <LlmOutputSchemaEditor value={value} disabled={false} advanced={<input aria-label="完整结构" />} onChange={set} />;
  }
  render(<Form />);
  fireEvent.click(screen.getByRole("button", { name: "设置结构化输出字段" }));
  fireEvent.change(screen.getByLabelText("result 类型"), { target: { value: "integer" } });
  const name = screen.getByLabelText("字段 1 名称");
  fireEvent.change(name, { target: { value: "count" } }); fireEvent.blur(name);
  expect(current.schema).toMatchObject({ properties: { count: { type: "integer" } }, required: ["count"], additionalProperties: false });
  fireEvent.click(screen.getByRole("button", { name: "添加输出字段" }));
  const second = screen.getByLabelText("字段 2 名称");
  fireEvent.change(second, { target: { value: "count" } }); fireEvent.blur(second);
  expect(screen.getByRole("alert").textContent).toContain("重复");
  fireEvent.click(screen.getByRole("button", { name: "删除字段 count" }));
  expect(current.schema).toMatchObject({ properties: { field2: { type: "string" } }, required: [] });
  fireEvent.click(screen.getByRole("button", { name: "移除结构化输出" }));
  expect(current).toBeUndefined();
  cleanup();
  const keep = { name: "advanced", schema: { type: "array", items: { type: "number" } } };
  const onChange = vi.fn();
  render(<LlmOutputSchemaEditor value={keep} disabled advanced={<input aria-label="完整结构" />} onChange={onChange} />);
  expect(screen.getByLabelText("完整结构")).toBeTruthy();
  expect((screen.getByRole("button", { name: "移除结构化输出" }) as HTMLButtonElement).disabled).toBe(true);
  expect(onChange).not.toHaveBeenCalled();
});

it("用普通货币编辑预算，保留百万分之一精度并区别清空和超精度", () => {
  const change = vi.fn();
  render(<LlmGovernanceEditor value={{ maxCostMicros: 50000, dataClassification: "internal" }} disabled={false} onChange={change} />);
  const input = screen.getByRole("spinbutton", { name: "单次调用费用上限" }) as HTMLInputElement;
  expect(input.value).toBe("0.05");
  fireEvent.change(input, { target: { value: "0.123456" } });
  expect(change).toHaveBeenLastCalledWith({ maxCostMicros: 123456, dataClassification: "internal" });
  fireEvent.change(input, { target: { value: "0.1234567" } });
  expect(screen.getByRole("alert").textContent).toContain("6 位小数");
  fireEvent.change(input, { target: { value: "" } });
  expect(change).toHaveBeenLastCalledWith({ dataClassification: "internal" });
});

it("数值控件即时传递输入、显式清空和键盘步进", () => {
  const field = FLOW_NODE_DEFINITIONS.map.fields.find(item => item.key === "limit")!;
  const change = vi.fn();
  render(<ConfigFieldEditor field={field} nodeKind="map" value={null} fallback={200} disabled={false} onChange={change} />);
  const input = screen.getByRole("spinbutton", { name: field.label }) as HTMLInputElement;
  expect(input.value).toBe("");
  expect(input.placeholder).toBe("留空保留全部输入行");
  fireEvent.change(input, { target: { value: "200" } });
  expect(change).toHaveBeenLastCalledWith(200);
  fireEvent.keyDown(input, { key: "ArrowUp" });
  expect(change).toHaveBeenLastCalledWith(201);
  fireEvent.change(input, { target: { value: "" } });
  expect(change).toHaveBeenLastCalledWith("");
});

it.each([[undefined, "过滤节点"], ["选择节点", "选择节点"]])("命令菜单的实际搜索框使用配置的名称 %s", (label, expected) => {
  render(<Command label={label}><CommandInput aria-label="过滤节点" /></Command>);
  expect(screen.getByRole("combobox", { name: expected })).toBeTruthy();
});

it("已持久化的大结果按服务器页码翻页，末页使用真实总行数", () => {
  const onPage = vi.fn();
  render(<DataflowResultTable rows={[{ n: 10000 }]} pagination={{ total: 10000, page: 999, onPage }} />);
  expect(screen.getByText(/第 1000 \/ 1000 页/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "10000" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "结果上一页" }));
  expect(onPage).toHaveBeenCalledWith(998);
  expect((screen.getByRole("button", { name: "结果下一页" }) as HTMLButtonElement).disabled).toBe(true);
});
