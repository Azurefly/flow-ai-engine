// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createElement, useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { ParticipantOperationEditor } from "../client/src/components/ParticipantOperationEditor";
import { createParticipantStateExample } from "../shared/participant-state-example";
import { createDefaultNodeConfig } from "../shared/workflow-node-contract";

vi.mock("../client/src/components/WorkflowParticipantPicker", () => ({
  WorkflowParticipantPicker: ({ label }: { label: string }) => createElement("div", null, label),
}));

function renderEditor(initialConfig: Record<string, unknown>, readOnly = false) {
  function Editor() {
    const [config, setConfig] = useState(initialConfig);
    return createElement(ParticipantOperationEditor, {
      config,
      workflowId: "receiver-test",
      disabled: readOnly,
      readOnly,
      targets: {},
      onChange: setConfig,
    });
  }
  render(createElement(Editor));
}

function renderOperation(path: string, readOnly = false) {
  const submit = createParticipantStateExample().nodes.find(node => node.id === "submit")!;
  renderEditor({ ...submit.config, assigneeFormField: path }, readOnly);
  return screen.getByRole<HTMLInputElement>("textbox", { name: "接收人字段路径" });
}

afterEach(cleanup);

it("建立关系时显示真实的默认接收来源，并可直接切换到指定人员", () => {
  renderEditor(createDefaultNodeConfig("operate"));
  fireEvent.change(screen.getByRole("combobox", { name: "提交关系" }), {
    target: { value: "create" },
  });
  const source = screen.getByRole<HTMLSelectElement>("combobox", { name: "接收人来源" });
  expect(source.value).toBe("receivers");
  expect(source.selectedOptions[0].textContent).toBe("运行上下文中的接收人");
  expect(screen.queryByText("选择接收人来源")).toBeNull();
  fireEvent.change(source, { target: { value: "user" } });
  expect(screen.getByText("选择接收人来源")).toBeTruthy();
});

it("按表单标签选择接收人后自动填入正确字段路径并清除提示", () => {
  const input = renderOperation("result.receiverUserid");
  const selector = screen.getByRole<HTMLSelectElement>("combobox", {
    name: "从本操作表单选择接收人字段",
  });
  const option = screen.getByRole<HTMLOptionElement>("option", { name: "接收人（receiverUserId）" });
  expect(screen.getByRole("status").textContent).toContain("此路径未匹配当前表单字段");
  fireEvent.change(selector, { target: { value: option.value } });
  expect(option.selected).toBe(true);
  expect(input.value).toBe("result.receiverUserId");
  expect(screen.queryByRole("status")).toBeNull();
});

it("保留手动输入的接收路径并提示如何使用附加结果字段", () => {
  const input = renderOperation("result.receiverUserId");
  fireEvent.change(input, { target: { value: "result.externalReceiver" } });
  expect(input.value).toBe("result.externalReceiver");
  expect(screen.getByRole("status").textContent).toContain("附加结果字段");
});

it.each(["input.receiverUserId", "vars.reviewers", "{{input.receiverPath}}"])(
  "保留运行时路径 %s，且不提示当前表单缺字段",
  path => {
    const input = renderOperation(path, true);
    expect(input.value).toBe(path);
    expect(input.matches(":disabled")).toBe(true);
    expect(screen.queryByRole("status")).toBeNull();
  }
);
