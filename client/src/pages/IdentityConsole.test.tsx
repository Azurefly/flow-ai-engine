// @vitest-environment jsdom
import React, { useState, type ComponentProps } from "react";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { renderConsole } from "../../../tests/render-console";
import { IamCenter } from "./IdentityConsole";

beforeAll(() => {
  Element.prototype.scrollIntoView ??= () => {};
  window.matchMedia ??= (query: string): MediaQueryList => Object.assign(new EventTarget(), {
    matches: false, media: query, onchange: null, addListener() {}, removeListener() {},
  });
});
afterEach(cleanup);
const account = { id: 5, username: "example", name: "示例成员", role: "user", status: "active", statusVersion: 2, departments: [] };
const initialForm = { username: "", name: "", password: "", email: "", role: "user" as const };
type Props = ComponentProps<typeof IamCenter>;
function identity(override: Partial<Props> = {}, fresh = account) {
  const toggle = vi.fn().mockRejectedValueOnce(new Error("其他管理员已更改账号")).mockResolvedValue(undefined);
  const create = vi.fn().mockRejectedValueOnce(new Error("用户名已存在"));
  function Page() {
    const [form, setForm] = useState<Props["form"]>(initialForm);
    return <IamCenter tab="users" currentUserId={1} changingStatus={false} roles={[]} creating={false}
      onToggleStatus={toggle} onCreate={create} form={form} setForm={setForm}
      aiForm={{ goal: "", defaultRole: "user", maxUsers: "5", password: "" }} aiPreview={null} previewing={false}
      setAiForm={() => {}} setAiPreview={() => {}} onPreview={() => {}} onConfirmPreview={vi.fn()} {...override} />;
  }
  return { ...renderConsole(<Page />, {
    "config.organizationDirectory": () => ({ units: [] }),
    "iam.userDirectory": input => ({ items: [input.search === account.username ? fresh : account], total: 1 }),
  }), toggle, create };
}
async function accountMenu() {
  const button = await screen.findByRole("button", { name: /更多账号操作/ });
  fireEvent.keyDown(button, { key: "ArrowDown" });
}

it("查看账号时不写入，发生冲突后必须读取最新版本再单独确认", async () => {
  const { toggle, requests } = identity({}, { ...account, statusVersion: 3 });
  await accountMenu();
  fireEvent.click(await screen.findByRole("menuitem", { name: "停用账号" }));
  expect(toggle).not.toHaveBeenCalled();
  const dialog = screen.getByRole("dialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "确认停用" }));
  expect(await within(dialog).findByRole("alert")).toBeTruthy();
  expect(toggle).toHaveBeenCalledWith(5, "active", 2);
  fireEvent.click(within(dialog).getByRole("button", { name: "刷新并重新确认" }));
  const confirm = await within(dialog).findByRole("button", { name: "确认停用" });
  expect(toggle).toHaveBeenCalledTimes(1);
  expect(requests.some(item => item.path === "iam.userDirectory" && (item.input as any)?.search === "example")).toBe(true);
  fireEvent.click(confirm);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(toggle).toHaveBeenLastCalledWith(5, "active", 3);
});

it("当前登录账号的状态操作不可用", async () => {
  const { toggle } = identity({ currentUserId: 5 });
  await accountMenu();
  const action = await screen.findByRole("menuitem", { name: "当前登录账号" });
  expect(action.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(action);
  expect(toggle).not.toHaveBeenCalled();
});

it("新增账号保留可访问标签、自动填充语义、客户端范围及失败后的填写内容", async () => {
  const { create } = identity();
  await screen.findByText("示例成员");
  fireEvent.click(screen.getAllByRole("button", { name: "新增用户" })[0]);
  const dialog = within(await screen.findByRole("dialog"));
  const user = dialog.getByLabelText("用户名（3–64 位）") as HTMLInputElement;
  const password = dialog.getByLabelText("初始密码（至少 12 位）") as HTMLInputElement;
  expect([user.minLength, user.maxLength, password.minLength, password.maxLength]).toEqual([3,64,12,256]);
  expect(password.autocomplete).toBe("new-password");
  expect((dialog.getByLabelText("邮箱（可选）") as HTMLInputElement).required).toBe(false);
  expect(dialog.getByLabelText("账号类型")).toBeTruthy();
  fireEvent.change(user, { target: { value: "example_user" } });
  fireEvent.change(dialog.getByLabelText("显示名称"), { target: { value: "新成员" } });
  fireEvent.change(password, { target: { value: "Example123456" } });
  fireEvent.click(dialog.getByRole("button", { name: "创建账号" }));
  await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
  expect((await dialog.findByRole("alert")).textContent).toContain("用户名已存在");
  expect(user.value).toBe("example_user");
  expect(password.value).toBe("Example123456");
});
