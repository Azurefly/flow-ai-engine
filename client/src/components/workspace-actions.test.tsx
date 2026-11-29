// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { UsersRound, Settings } from "lucide-react";
import { toast } from "sonner";
import { WorkspaceHeader } from "./WorkspaceHeader";
import { IdentityWorkspace } from "./IdentityWorkspace";
import { CreationDialog } from "./CreationDialog";
import { Toaster } from "./ui/sonner";
import { isIdentityWorkspaceView } from "@shared/primary-navigation";

afterEach(cleanup);
beforeAll(() => {
  window.matchMedia ??= query => Object.assign(new EventTarget(), {
    matches: false, media: query, onchange: null, addListener() {}, removeListener() {},
  });
  HTMLElement.prototype.scrollIntoView ??= () => {};
});

it("主导航保留链接目标和当前工作区，从身份导航进入组织后仍能收起和展开", () => {
  const onNavigate = vi.fn();
  expect((["identity", "organization", "config", "agents"] as const).map(isIdentityWorkspaceView)).toEqual([true, true, false, false]);
  render(<><WorkspaceHeader platformName="流程引擎" user={{ role: "admin" }}
    nav={[{ id: "identity", label: "用户与权限", icon: UsersRound }, { id: "system", label: "系统配置", icon: Settings }]}
    activeSection="identity" systemRootView="config" onSearch={() => {}} onNavigate={onNavigate}
    onLogout={() => {}} mobileOpen={false} onOpenMobile={() => {}} />
    <IdentityWorkspace active="users" onNavigate={onNavigate}><h1>用户账号</h1></IdentityWorkspace></>);
  const primary = within(screen.getByRole("navigation", { name: "工作空间主导航" }));
  expect(primary.getByRole("link", { name: "用户与权限" }).getAttribute("aria-current")).toBe("page");
  fireEvent.click(primary.getByRole("link", { name: "系统配置" }));
  expect(onNavigate).toHaveBeenCalledWith("system");
  const category = within(screen.getByRole("navigation", { name: "用户与权限分类" }));
  const org = category.getByRole("link", { name: "组织架构" });
  expect(org.getAttribute("href")).toMatch(/system\/organization/);
  fireEvent.click(screen.getByRole("button", { name: "收起用户与权限导航" }));
  fireEvent.click(org);
  expect(onNavigate).toHaveBeenCalledWith({ section: "system", view: "organization" });
  fireEvent.click(screen.getByRole("button", { name: "展开用户与权限导航" }));
  expect(category.getByRole("link", { name: "用户账号" }).getAttribute("aria-current")).toBe("page");
});

it("创建提交期间禁用全部字段和取消动作，失败后保留输入并允许再次提交", () => {
  const submit = vi.fn(), close = vi.fn();
  const dialog = (pending: boolean, errorMessage?: string) =>
    <CreationDialog open title="新增业务" description="登记业务项目" pending={pending} submitLabel="创建业务"
      onSubmit={submit} onOpenChange={close} errorMessage={errorMessage}>
      <label>业务名称<input defaultValue="测试业务" /></label>
    </CreationDialog>;
  const { rerender } = render(dialog(false));
  const input = screen.getByRole("textbox", { name: "业务名称" }) as HTMLInputElement;
  fireEvent.change(input, { target: { value: "季度核对" } });
  fireEvent.click(screen.getByRole("button", { name: "创建业务" }));
  expect(submit).toHaveBeenCalledOnce();
  rerender(dialog(true));
  expect(input.matches(":disabled")).toBe(true);
  fireEvent.submit(input.form!);
  fireEvent.click(screen.getByRole("button", { name: "关闭" }));
  expect(submit).toHaveBeenCalledOnce();
  expect(close).not.toHaveBeenCalled();
  rerender(dialog(false, "项目代号已被使用"));
  expect(input.value).toBe("季度核对");
  expect(screen.getByRole("alert").textContent).toContain("项目代号已被使用");
  fireEvent.click(screen.getByRole("button", { name: "创建业务" }));
  expect(submit).toHaveBeenCalledTimes(2);
});

it("操作提示暴露中文关闭控件，关闭后从消息列表移除，另一条提示仍可操作", async () => {
  render(<Toaster />);
  const action = vi.fn();
  await act(async () => { toast("流程已保存", { duration: Infinity }); });
  const message = await screen.findByText("流程已保存");
  const item = message.closest("li")!;
  fireEvent.click(within(item).getByRole("button", { name: "关闭提示" }));
  await waitFor(() => expect(screen.queryByText("流程已保存")).toBeNull());
  await act(async () => { toast("有未读审批", { action: { label: "查看审批", onClick: action }, duration: Infinity }); });
  fireEvent.click(await screen.findByRole("button", { name: "查看审批" }));
  expect(action).toHaveBeenCalledOnce();
});
