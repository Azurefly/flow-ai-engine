// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import Home from "@/pages/Home";
import { BusinessCenter } from "@/components/ProjectWorkspace";
import ProcessWorkbench from "@/components/ProcessWorkbench";
import { renderConsole } from "../render-console";

afterEach(cleanup);
beforeAll(() => {
  window.matchMedia ??= query => Object.assign(new EventTarget(), { media: query, matches: false, onchange: null, addListener() {}, removeListener() {} });
  HTMLElement.prototype.scrollIntoView ??= () => {};
});

it("会话查询失败时先提供重试，登录表单使用原生校验并保留服务端错误", async () => {
  let available = false;
  const login = vi.fn(() => { throw new Error("用户名或密码不正确"); });
  const { requests } = renderConsole(<Home />, {
    "config.publicGeneral": () => ({ platformName: "验收系统" }),
    "auth.me": () => { if (!available) throw new Error("暂时不可用"); return null; },
    "auth.login": login,
  });
  expect((await screen.findByRole("alert")).textContent).toContain("登录状态暂不可用");
  expect(screen.queryByLabelText("密码")).toBeNull();
  available = true;
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  const username = await screen.findByRole("textbox", { name: "用户名" }) as HTMLInputElement;
  const password = screen.getByLabelText("密码") as HTMLInputElement;
  expect(username.autocomplete).toBe("username");
  expect(password.autocomplete).toBe("current-password");
  expect(password.checkValidity()).toBe(false);
  fireEvent.change(username, { target: { value: "fixture" } });
  fireEvent.change(password, { target: { value: "synthetic-password" } });
  fireEvent.click(screen.getByRole("button", { name: "登录流程引擎" }));
  expect((await screen.findByRole("alert")).textContent).toContain("用户名或密码不正确");
  expect(login).toHaveBeenCalledWith({ username: "fixture", password: "synthetic-password" });
  expect(requests.some(r => r.path.startsWith("workflow."))).toBe(false);
});

const project = (id: string) => ({ id, name: "季度台账" + id, code: "LEDGER" + id, status: "active", workflowCount: 0, createdAt: "2026-01-01" });
const directories = { "directoryImport.access": () => ({ canImport: false }), "project.activeDomains": () => [],
  "project.searchActiveUnits": () => ({ items: [], total: 0 }), "project.searchActiveUsers": () => ({ items: [], total: 0 }) };

it("业务分页向服务端查询当前页，调整每页条数和关键词后从第一页读取，成员只看到允许的操作", async () => {
  const load = vi.fn(({ page, limit, search }) => ({ items: [project(search || String(page))], page, total: search ? 1 : 31, limit }));
  const open = vi.fn();
  renderConsole(<BusinessCenter status="active" canCreate={false} onStatusChange={() => {}} onOpenProject={open}/>,
    { ...directories, "project.page": load });
  await screen.findAllByText("季度台账1");
  expect(load).toHaveBeenCalledWith(expect.objectContaining({ page: 1, limit: 10, status: "active" }));
  expect(screen.queryByRole("button", { name: "新增业务" })).toBeNull();
  fireEvent.click(screen.getAllByRole("button", { name: "下一页" })[0]);
  await screen.findAllByText("季度台账2");
  fireEvent.change(screen.getAllByLabelText("每页显示数量")[0], { target: { value: "25" } });
  await waitFor(() => expect(load).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1, limit: 25 })));
  fireEvent.change(screen.getByPlaceholderText("搜索业务名称、代号或工作域"), { target: { value: "合规" } });
  fireEvent.click(screen.getByRole("button", { name: "查询", exact: true }));
  await screen.findAllByText("季度台账合规");
  expect(load).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1, search: "合规" }));
  fireEvent.click(screen.getByRole("button", { name: "进入" }));
  expect(open).toHaveBeenCalledWith(expect.objectContaining({ id: "合规" }));
});

it("业务清单读取失败后可以重试，有创建权限的用户可打开和取消新增表单", async () => {
  let fail = true;
  renderConsole(<BusinessCenter status="active" canCreate onStatusChange={() => {}} onOpenProject={() => {}}/>,
    { ...directories, "project.page": () => { if (fail) throw new Error("读取失败"); return { items: [], total: 0, page: 1 }; } });
  const alert = await screen.findByRole("alert");
  fail = false;
  fireEvent.click(within(alert).getByRole("button", { name: /重试|重新读取/ }));
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  fireEvent.click(screen.getByRole("button", { name: "新增业务" }));
  const dialog = await screen.findByRole("dialog");
  expect(dialog.querySelector("input[required]")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

it("待办的流程类型、选中后的批量操作和每页条数均随真实列表状态更新", async () => {
  window.history.replaceState({}, "", "#/runs");
  const tasks = vi.fn(() => ({ items: [{ id: "task-one", workflowName: "季度审批", nodeName: "部门核准",
    flowType: "state", status: "pending", runId: "run-one", actions: { canClaim: true }, canManage: true }], nextCursor: null }));
  renderConsole(<ProcessWorkbench accountId={23}/>, {
    "task.dashboard": () => ({ counts: { todo: 1, done: 0, initiated: 0, all: 1 }, recentTasks: [] }),
    "task.page": tasks,
  });
  fireEvent.change(await screen.findByRole("combobox", { name: "已启动流程视图" }), { target: { value: "todo" } });
  await screen.findAllByText("季度审批");
  expect(screen.getAllByText("状态流程").length).toBeGreaterThan(0);
  const size = screen.getByLabelText("每页条数") as HTMLSelectElement;
  expect(size.value).toBe("10");
  expect(Array.from(size.options, option => option.value)).toEqual(["10", "20", "50", "100"]);
  const checkbox = screen.getAllByRole("checkbox")[0];
  fireEvent.click(checkbox);
  expect((checkbox as HTMLInputElement).checked).toBe(true);
  expect(screen.getAllByRole("button", { name: /批量领取|批量办理/ }).length).toBeGreaterThan(0);
  fireEvent.click(checkbox);
  expect(screen.queryByRole("button", { name: /批量领取/ })).toBeNull();
  fireEvent.change(size, { target: { value: "20" } });
  await waitFor(() => expect(tasks).toHaveBeenLastCalledWith(expect.objectContaining({ view: "todo", limit: 20 })));
});

it("工作台按完整业务编号精确筛选，返回第一页并在实例导航中保留筛选", async () => {
  window.history.replaceState({}, "", "#/runs");
  const row = (workflowName: string, businessKey: string | null) => ({
    id: "synthetic-instance",
    workflowName,
    flowType: "control",
    businessKey,
    status: "waiting",
    canViewRun: true,
  });
  const instances = vi.fn(({ cursor, businessKey }) => businessKey
    ? { items: [row("编号命中实例", businessKey)], nextCursor: null, hasMore: false }
    : cursor
      ? { items: [row("第二页合成实例", "123")], nextCursor: null, hasMore: false }
      : { items: [row("既有无编号实例", null)], nextCursor: "next-page", hasMore: true });
  const open = vi.fn();
  renderConsole(<ProcessWorkbench accountId={23} onOpenRun={open} onClearTaskRoute={() => {}} onBackFromRun={() => {}}/>, {
    "task.dashboard": () => ({ counts: { todo: 0, done: 0, initiated: 1, all: 2 }, recent: [] }),
    "task.instancePage": instances,
  });

  fireEvent.change(await screen.findByRole("combobox", { name: "已启动流程视图" }), { target: { value: "all" } });
  await screen.findAllByText("既有无编号实例");
  const nextPage = screen.getByRole("button", { name: "下一页" }) as HTMLButtonElement;
  await waitFor(() => expect(nextPage.disabled).toBe(false));
  fireEvent.click(nextPage);
  await screen.findAllByText("第二页合成实例");
  expect(instances).toHaveBeenLastCalledWith(expect.objectContaining({ view: "all", cursor: "next-page" }));

  const filter = screen.getByRole("textbox", { name: "按业务编号精确查找" });
  fireEvent.change(filter, { target: { value: "00123" } });
  await screen.findAllByText("编号命中实例");
  expect(instances).toHaveBeenLastCalledWith(expect.objectContaining({ view: "all", businessKey: "00123" }));
  expect(instances.mock.lastCall?.[0].cursor).toBeUndefined();
  expect(instances.mock.lastCall?.[0].search).toBeUndefined();
  expect(screen.getAllByText("00123", { exact: true })).toHaveLength(2);
  fireEvent.click(screen.getAllByRole("button", { name: "实例详情" })[0]);
  expect(open).toHaveBeenCalledWith({ runId: "synthetic-instance" }, expect.objectContaining({ businessKey: "00123", view: "all" }));

  fireEvent.click(screen.getByRole("button", { name: "重置筛选" }));
  expect((filter as HTMLInputElement).value).toBe("");
  await screen.findAllByText("既有无编号实例");
});
