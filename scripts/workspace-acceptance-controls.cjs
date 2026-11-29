const accountMenu = page => page.getByRole("button", { name: /^账户菜单/ });

async function requestLogout(page) {
  await accountMenu(page).click();
  await page.getByRole("menuitem", { name: "退出登录", exact: true }).click();
}

async function openEditorNotice(notice) {
  await notice.waitFor({ state: "visible" });
  if (!(await notice.evaluate(element => element.open))) await notice.locator("summary").click();
  return notice;
}

module.exports = { accountMenu, requestLogout, openEditorNotice };
