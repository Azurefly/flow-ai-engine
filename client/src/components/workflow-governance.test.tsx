// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { renderConsole } from "../../../tests/render-console";
import { workflowReviewSnapshot } from "@shared/workflow-review-snapshot";
import { workflowViewState } from "@shared/workflow-view-access";
import WorkflowAccessNotice from "./WorkflowAccessNotice";
import WorkflowReviewDialog from "./WorkflowReviewDialog";
import WorkflowSubflowSnapshots from "./WorkflowSubflowSnapshots";
import type { Definition } from "../../../server/workflow-service";

afterEach(cleanup);

it("审核以打开时的版本为准，重新读取后才提交更新的版本，并防止重复确认", async () => {
  const row = { id: "flow-test", name: "示例审批", flowType: "state", status: "draft", definitionVersion: 4,
    auditStatus: "init" as const, definition: { nodes: [{}], edges: [] }, actions: { canReview: true } };
  const onClose = vi.fn();
  const revised = { ...row, definitionVersion: 5 };
  let confirm!: () => void;
  const audit = vi.fn(() => new Promise<void>(resolve => { confirm = resolve; }));
  const display = (version: typeof row) => <WorkflowReviewDialog projectId="proj-test" initial={workflowReviewSnapshot(version)}
    decision="approved" onClose={onClose} onViewDefinition={() => {}} />;
  const { rerender } = renderConsole(display(row), { "project.workflows": () => [revised], "project.auditWorkflow": audit });
  rerender(display(revised));
  expect(within(screen.getByLabelText("本次审核版本")).getByText("v4")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "重新读取审核版本" }));
  await screen.findByText("v5");
  const button = screen.getByRole("button", { name: "确认通过" }) as HTMLButtonElement;
  fireEvent.click(button); fireEvent.click(button);
  await waitFor(() => expect(audit).toHaveBeenCalledTimes(1));
  expect(audit).toHaveBeenCalledWith({ projectId: "proj-test", workflowId: row.id, auditStatus: "approved", expectedDefinitionVersion: 5, expectedAuditStatus: "init" });
  expect(button.disabled).toBe(true);
  confirm();
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
});

it("服务端拒绝后保留原审核版本，重新读取失权状态后阻止提交", async () => {
  const row = { id: "flow-test", name: "待审核", flowType: "state", status: "draft", definitionVersion: 2,
    auditStatus: "init" as const, actions: { canReview: true } };
  const close = vi.fn();
  const audit = vi.fn(() => { throw new Error("审核版本已变化"); });
  renderConsole(<WorkflowReviewDialog projectId="proj-test" initial={workflowReviewSnapshot(row)} decision="rejected" onClose={close} onViewDefinition={() => {}} />, {
    "project.auditWorkflow": audit, "project.workflows": () => [{ ...row, definitionVersion: 3, actions: { canReview: false } }],
  });
  fireEvent.click(screen.getByRole("button", { name: "确认驳回" }));
  await screen.findByRole("alert");
  expect(screen.getByText("v2")).toBeTruthy();
  expect(close).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "重新读取审核版本" }));
  await screen.findByText("v3");
  expect((screen.getByRole("button", { name: "确认驳回" }) as HTMLButtonElement).disabled).toBe(true);
  expect(audit).toHaveBeenCalledTimes(1);
});

it.each(["denied", "unavailable", "checking"] as const)("访问状态 %s 隐藏流程内容，给出返回和重新读取入口", state => {
  const retry = vi.fn(), back = vi.fn();
  const actual = workflowViewState({ workflowId: "flow", accessWorkflowId: "flow", status: state === "checking" ? "pending" : "error", errorCode: state === "denied" ? "FORBIDDEN" : undefined });
  const view = render(<WorkflowAccessNotice workflowId="flow" state={actual} refreshing={false} retainedDraft onRetry={retry} onBack={back} />);
  expect(screen.getByRole(state === "checking" ? "status" : "alert")).toBeTruthy();
  expect(screen.getByText(/未保存修改已保留/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "重新检查流程权限" }));
  fireEvent.click(screen.getByRole("button", { name: "返回业务中心" }));
  expect(retry).toHaveBeenCalledTimes(1); expect(back).toHaveBeenCalledTimes(1);
  view.rerender(<WorkflowAccessNotice workflowId="flow" state={actual} refreshing retainedDraft onRetry={retry} onBack={back} />);
  expect((screen.getByRole("button", { name: "正在重新检查…" }) as HTMLButtonElement).disabled).toBe(true);
});

it("子流程引用展示本地快照，更新失败必须先核对版本，已发布和只读时不能改写", async () => {
  const definition = { schemaVersion: 1, viewport: { x: 0, y: 0, zoom: 1 }, settings: {}, edges: [],
    nodes: [{ id: "child", type: "subflow", name: "子流程引用", position: { x: 0, y: 0 }, config: { subflowId: "child-version" } }] } as Definition;
  const save = vi.fn().mockRejectedValue(new Error("版本冲突")), resolve = vi.fn();
  const form = (canEdit: boolean, published: boolean) => <WorkflowSubflowSnapshots workflowId="parent" savedVersion={2}
    definition={definition} canEdit={canEdit} published={published} busy={false} onSave={save} onResolve={resolve} />;
  const view = render(form(true, false));
  expect(screen.getByRole("status").textContent).toContain("1 个引用尚未保存快照");
  const button = screen.getByRole("button", { name: "更新子流程快照并保存" }) as HTMLButtonElement;
  fireEvent.click(button); fireEvent.click(button);
  const error = await screen.findByRole("alert");
  expect(error.textContent).toContain("版本冲突");
  expect(save).toHaveBeenCalledTimes(1);
  expect(button.disabled).toBe(true);
  fireEvent.click(within(error).getByRole("button"));
  expect(resolve).toHaveBeenCalledTimes(1);
  for (const [canEdit, published] of [[true,true],[false,false]]) {
    view.rerender(form(canEdit, published));
    expect(screen.queryByRole("button", { name: "更新子流程快照并保存" })).toBeNull();
  }
});
