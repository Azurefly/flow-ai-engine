const { acceptanceTarget } = require("./acceptance-target.cjs");
const { browserFixtureProcess } = require("./browser-fixture-process.cjs");
const { accountMenu, requestLogout } = require("./workspace-acceptance-controls.cjs");
const startFixture = browserFixtureProcess(process.env);
const assert = require("node:assert/strict");
const { randomBytes } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const {
  chromium,
  expect,
} = require("../tests/automation/e2e/node_modules/@playwright/test");
const root = path.resolve(__dirname, "..");
const base = acceptanceTarget(process.env) + "/";
const verifyUpdated = process.env.FLOW_UI_EXPECT_UPDATED === "1";
const verifySources = process.env.FLOW_UI_PERMISSION_SOURCES === "1";
const verifyStatus = process.env.FLOW_UI_ACCOUNT_STATUS === "1";
const verifyProjectPaging = process.env.FLOW_UI_PROJECT_PAGING === "1";
const verifyProjectLifecycle = process.env.FLOW_UI_PROJECT_LIFECYCLE === "1";
const verifyLoopPolicy = process.env.FLOW_UI_LOOP_POLICY === "1";
const verifyWorkflowRevision = process.env.FLOW_UI_WORKFLOW_REVISION === "1";
const verifyRunControls = process.env.FLOW_UI_RUN_CONTROLS === "1";
const verifyFormPreview = process.env.FLOW_UI_FORM_PREVIEW === "1";
const verifyTaskDraft = process.env.FLOW_UI_TASK_DRAFT === "1";
const verifyTaskLayout = process.env.FLOW_UI_TASK_LAYOUT === "1";
const tag = "uiconfig_" + randomBytes(6).toString("hex");
const login = {
  username: tag + "_admin",
  password: "Test9_" + randomBytes(24).toString("base64url"),
};
const memberLogin = {
  username: tag + "_disabled",
  password: "Test9_" + randomBytes(24).toString("base64url"),
};
const peerLogin = { username: tag + "_peer", password: "Test9_" + randomBytes(24).toString("base64url") };
const directory = path.join(root, ".cache", tag);
fs.mkdirSync(directory, { recursive: true });
let fixture;
const helper = fs.readFileSync(
  path.join(__dirname, "browser-config-fixtures.mjs"),
  "utf8"
);

function remoteOnce(intent) {
  return new Promise((resolve, reject) => {
    const child = startFixture();
    let stdout = "",
      stderr = "";
    child.stdout.on("data", chunk => {
      stdout += chunk.toString("utf8");
      for (const line of stdout.split("\n")) {
        try {
          const value = JSON.parse(line);
          if (value.fixture) {
            fixture = value.fixture;
            fs.writeFileSync(
              path.join(directory, "fixture.json"),
              JSON.stringify(fixture),
              "utf8"
            );
          }
        } catch {
          /* The last output line may still be incomplete. */
        }
      }
    });
    child.stderr.on("data", chunk => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", reject);
    child.on("close", code =>
      code === 0
        ? resolve(stdout)
        : reject(new Error(`Fixture operation failed (${code}): ${stderr}`))
    );
    child.stdin.end(
      "const browserFixtureIntent = " + JSON.stringify(intent) + ";\n" + helper
    );
  });
}

async function remote(intent) {
  try {
    return await remoteOnce(intent);
  } catch (error) {
    // A banner timeout happens before authentication: no remote command started.
    if (
      intent.action !== "cleanup" ||
      !error.message.includes("Connection timed out during banner exchange")
    )
      throw error;
    await new Promise(resolve => setTimeout(resolve, 2000));
    return remoteOnce(intent);
  }
}

function executable() {
  if (process.env.FLOW_UI_BROWSER_EXECUTABLE)
    return process.env.FLOW_UI_BROWSER_EXECUTABLE;
  const browsers = path.join(process.env.LOCALAPPDATA, "ms-playwright");
  const installed = fs
    .readdirSync(browsers)
    .filter(name => /^chromium-\d+$/.test(name))
    .sort((a, b) => Number(b.split("-")[1]) - Number(a.split("-")[1]));
  const candidate = installed
    .map(name => path.join(browsers, name, "chrome-win64", "chrome.exe"))
    .find(file => fs.existsSync(file));
  assert(
    candidate,
    "No installed Chromium found; set FLOW_UI_BROWSER_EXECUTABLE"
  );
  return candidate;
}

(async () => {
  let browser;
  const diagnostics = [];
  try {
    await remote({
      action: "setup",
      tag,
      login,
      disabledPassword: memberLogin.password,
      pagination: verifyProjectPaging,
      loopPolicy: verifyLoopPolicy,
      runControls: verifyRunControls,
      formPreview: verifyFormPreview,
      peerLogin,
    });
    assert.equal(fixture.workflows.length, 3 + Number(verifyLoopPolicy) + Number(verifyRunControls));
    if (verifyRunControls)
      console.log((await remote({ action: "verify_run_controls", fixture, login, memberLogin, peerLogin })).trim());
    if (verifyWorkflowRevision)
      console.log((await remote({ action: "verify_revision", fixture, login })).trim());
    if (verifyProjectPaging)
      console.log((await remote({ action: "verify_pagination", fixture, login, memberLogin })).trim());
    if (verifyProjectLifecycle)
      console.log((await remote({ action: "verify_lifecycle", fixture, login, memberLogin })).trim());
    browser = await chromium.launch({
      headless: true,
      executablePath: executable(),
    });
    const context = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
      serviceWorkers: "block",
    });
    await context.route("**/*", route =>
      route.request().url().startsWith(base) ? route.continue() : route.abort()
    );
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on("requestfailed", request => diagnostics.push({ path: new URL(request.url()).pathname, error: request.failure()?.errorText }));
    page.on("response", response => { const path = new URL(response.url()).pathname; if (response.status() >= 400 && path.endsWith(".js")) diagnostics.push({ asset: path, status: response.status() }); });
    page.on("console", message => {
      if (message.type() !== "error") return;
      let text = message.text();
      for (const secret of [login.password, memberLogin.password, peerLogin.password]) text = text.replaceAll(secret, "[credential]");
      diagnostics.push({ console: text.slice(0, 1000), location: message.location().url?.split("?")[0] });
    });
    const requests = [];
    page.on("request", request => requests.push(request.url()));
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(base, { waitUntil: "domcontentloaded" });
    await page.getByLabel("用户名", { exact: true }).fill(login.username);
    await page.getByLabel("密码", { exact: true }).fill(login.password);
    await page
      .getByRole("button", { name: "登录流程引擎", exact: true })
      .click();
    await page.locator("[data-workspace-header]").waitFor();
    await page
      .getByText("正在读取当前账号可见的业务项目…", { exact: true })
      .waitFor({ state: "hidden" });
    await page.locator("[data-aiflow-business-center]").waitFor();
    await page.screenshot({
      path: path.join(directory, "home.png"),
      fullPage: true,
    });
    console.log(
      JSON.stringify({
        stage: "home",
        text: (await page.locator("body").innerText()).slice(0, 2400),
        directory,
      })
    );
    if (verifyProjectPaging) {
      const center = page.locator("[data-aiflow-business-center]");
      await center.getByLabel("搜索业务名称、代号或工作域").fill(fixture.tag);
      await center.getByRole("button", { name: "查询", exact: true }).click();
      await page.waitForFunction(() => document.querySelector("[data-aiflow-business-center] table tbody")?.children.length === 10 && document.querySelector("[data-aiflow-business-center]")?.textContent.includes("共 13 个业务项目"));
      assert((await center.innerText()).includes("共 13 个业务项目"));
      await center.getByRole("button", { name: "下一页", exact: true }).click();
      await page.waitForFunction(() => document.querySelector("[data-aiflow-business-center] table tbody")?.children.length === 3);
      assert((await center.innerText()).includes("2 / 2"));
      await center.getByLabel("每页显示数量").selectOption("25");
      await page.waitForFunction(() => document.querySelector("[data-aiflow-business-center] table tbody")?.children.length === 13);
      const importInput = page.locator('input[type="file"][accept=".csv,text/csv"]');
      await importInput.setInputFiles({ name: "invalid.csv", mimeType: "text/csv", buffer: Buffer.from("业务代号,业务名称\n1INVALID,无效代号\n", "utf8") });
      await page.getByText("业务代号须以字母开头，且仅包含字母、数字、下划线或连字符，长度为 2–64 个字符。", { exact: true }).waitFor();
      await importInput.setInputFiles({ name: "duplicate.csv", mimeType: "text/csv", buffer: Buffer.from(`业务代号,业务名称\n${fixture.projects[0].code},重复导入\n`, "utf8") });
      await page.getByText("业务代号已存在：" + fixture.projects[0].code + "。请先修正 CSV 再导入。", { exact: true }).waitFor();
      const importedProject = { code: fixture.tag.toUpperCase() + "_CSV", name: "CSV导入_" + fixture.tag };
      fixture.pendingProjects = [importedProject];
      fs.writeFileSync(path.join(directory, "fixture.json"), JSON.stringify(fixture), "utf8");
      await importInput.setInputFiles({ name: "valid.csv", mimeType: "text/csv", buffer: Buffer.from(`业务代号,业务名称,工作域代号\n${importedProject.code},${importedProject.name},${fixture.csvDomainCode}\n`, "utf8") });
      await page.getByText("已导入 1 个业务项目。", { exact: true }).waitFor();
      await page.waitForFunction(() => document.querySelector("[data-aiflow-business-center] table tbody")?.children.length === 14);
      await center.getByLabel("搜索业务名称、代号或工作域").fill(fixture.tag + "%_");
      await center.getByRole("button", { name: "查询", exact: true }).click();
      await center.getByText("没有符合条件的业务项目。请调整筛选条件，或重置筛选。", { exact: true }).first().waitFor();
      await page.goto(`${base}#/flows/project/${fixture.projectId}`, { waitUntil: "domcontentloaded" });
      await page.locator("[data-aiflow-business-selector]").waitFor();
      await page.getByRole("button", { name: "切换当前受权业务", exact: true }).click();
      await page.getByLabel("搜索有权限的业务项目").fill(fixture.projects[11].code);
      await page.getByRole("option").filter({ hasText: fixture.projects[11].code }).click();
      await page.waitForFunction(code => document.querySelector("[data-aiflow-business-selector]")?.textContent.includes(code), fixture.projects[11].code);
      await page.screenshot({ path: path.join(directory, "project-pagination.png"), fullPage: true });
      await page.goto(`${base}#/warehouse`, { waitUntil: "domcontentloaded" });
      await page.getByRole("combobox", { name: /切换流程仓库项目/ }).click();
      await page.getByLabel("搜索仓库项目").fill(fixture.projects[0].code);
      await page.getByRole("option", { name: `${fixture.projects[0].code} · ${fixture.projects[0].name}`, exact: true }).click();
      await page.getByRole("combobox", { name: `切换流程仓库项目，当前：${fixture.projects[0].code} · ${fixture.projects[0].name}`, exact: true }).waitFor();
      await page.screenshot({ path: path.join(directory, "warehouse-project-search.png"), fullPage: true });
      assert.equal(requests.some(url => /(?:\/|,)project\.list(?:\?|,|$)/.test(url)), false, "浏览器仍在读取全量项目列表");
      console.log(JSON.stringify({ stage: "project-pagination-browser", defaultPage: 10, secondPage: 3, pageSizeChanged: true, literalSearch: true, csvInvalidCodeFeedback: true, csvDuplicateBlocked: true, csvCreated: true, csvDomainTested: Boolean(fixture.csvDomainCode), directRoute: true, remoteSelector: true, warehouseSearch: true, fullProjectListRequests: 0 }));
    }
    if (verifyProjectLifecycle) {
      const center = page.locator("[data-aiflow-business-center]");
      await center.getByLabel("搜索业务名称、代号或工作域").fill(fixture.tag);
      await center.getByRole("button", { name: "查询", exact: true }).click();
      await center.getByRole("button", { name: `更多业务操作：界面隔离验收_${fixture.tag}`, exact: true }).click();
      await page.getByRole("button", { name: `归档业务：界面隔离验收_${fixture.tag}`, exact: true }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("button", { name: "确认归档业务", exact: true }).waitFor();
      const before = requests.filter(url => url.includes("project.changeStatus")).length;
      await dialog.getByRole("button", { name: "取消", exact: true }).click();
      assert.equal(requests.filter(url => url.includes("project.changeStatus")).length, before);
      const action = page.getByRole("button", { name: `归档业务：界面隔离验收_${fixture.tag}`, exact: true });
      if (!(await action.isVisible())) await center.getByRole("button", { name: `更多业务操作：界面隔离验收_${fixture.tag}`, exact: true }).click();
      await action.click();
      await page.getByRole("dialog").getByRole("button", { name: "确认归档业务", exact: true }).click();
      await page.getByText("业务及在用流程已归档，历史数据已保留。", { exact: true }).waitFor();
      await center.getByRole("button", { name: "已归档", exact: true }).click();
      await center.getByRole("button", { name: "查看归档", exact: true }).click();
      await page.getByRole("dialog").getByRole("heading", { name: "已归档流程", exact: true }).waitFor();
      await page.getByRole("dialog").getByRole("link", { name: "查看历史", exact: true }).nth(2).waitFor({ state: "visible" });
      assert.equal(await page.getByRole("dialog").getByRole("link", { name: "查看历史", exact: true }).count(), 3);
      await page.screenshot({ path: path.join(directory, "project-archive-history.png"), fullPage: true });
      await page.getByRole("dialog").getByRole("button", { name: "恢复业务", exact: true }).click();
      await page.getByText("业务已恢复，请按需恢复流程并重新发布。", { exact: true }).waitFor();
      await center.getByRole("button", { name: "在用业务", exact: true }).click();
      await remote({ action: "restore_owned_workflows", fixture });
      console.log(JSON.stringify({ stage: "project-lifecycle-browser", cancelNoMutation: true, explicitArchive: true, archiveScope: true, historyReadable: true, explicitRestore: true }));
    }
    if (verifyRunControls) {
      const monitorUrl = `${base}#/runs/monitor/${fixture.controlWorkflowId}/${fixture.controlRunId}`;
      const openMonitor = async (target, credentials) => {
        await target.goto(base, { waitUntil: "domcontentloaded" });
        await target.getByLabel("用户名", { exact: true }).fill(credentials.username);
        await target.getByLabel("密码", { exact: true }).fill(credentials.password);
        await target.getByRole("button", { name: "登录流程引擎", exact: true }).click();
        await target.locator('input[type="password"]').waitFor({ state: "hidden" });
        await accountMenu(target).waitFor();
        await target.goto(monitorUrl, { waitUntil: "domcontentloaded" });
        try { await target.locator("[data-run-detail-panel]").waitFor(); }
        catch (error) {
          fs.writeFileSync(path.join(directory, credentials.username.endsWith("_peer") ? "peer-monitor-failure.json" : "initiator-monitor-failure.json"), JSON.stringify({ url: target.url(), text: (await target.locator("body").innerText()).slice(0, 6000) }), "utf8");
          await target.screenshot({ path: path.join(directory, "monitor-open-failure.png"), fullPage: true });
          throw error;
        }
      };
      const peerContext = await browser.newContext({ viewport: { width: 1440, height: 1000 }, serviceWorkers: "block" });
      const memberContext = await browser.newContext({ viewport: { width: 1440, height: 1000 }, serviceWorkers: "block" });
      for (const scoped of [peerContext, memberContext]) await scoped.route("**/*", route => route.request().url().startsWith(base) ? route.continue() : route.abort());
      try {
        const observer = await peerContext.newPage();
        await openMonitor(observer, peerLogin);
        await observer.locator("[data-run-controls-readonly]").waitFor();
        for (const name of ["暂停运行", "恢复运行", "取消运行", "终止运行"])
          assert.equal(await observer.getByRole("button", { name, exact: true }).count(), 0);
        await observer.screenshot({ path: path.join(directory, "readonly-run-controls.png"), fullPage: true });
        await page.goto(monitorUrl, { waitUntil: "domcontentloaded" });
        await page.getByRole("button", { name: "暂停运行", exact: true }).waitFor();
        await page.getByRole("button", { name: "暂停运行", exact: true }).click();
        await page.getByRole("dialog").getByRole("button", { name: "确认暂停", exact: true }).click();
        await page.getByRole("button", { name: "恢复运行", exact: true }).waitFor();
        await page.getByRole("button", { name: "恢复运行", exact: true }).click();
        await page.getByRole("button", { name: "暂停运行", exact: true }).waitFor();
        const initiator = await memberContext.newPage();
        await openMonitor(initiator, memberLogin);
        await initiator.getByRole("button", { name: "取消运行", exact: true }).waitFor();
        await initiator.getByRole("button", { name: "取消运行", exact: true }).click();
        const confirm = initiator.getByRole("dialog").getByRole("button", { name: "确认取消", exact: true });
        assert.equal(await confirm.isEnabled(), true);
        await remote({ action: "revoke_run_permission", fixture, login });
        await initiator.waitForFunction(() => [...document.querySelectorAll('[role="dialog"] button')].some(button => button.textContent.trim() === "确认取消" && button.disabled));
        await initiator.getByRole("dialog").getByText("当前权限或运行状态已变化，此操作不可提交。请返回并刷新运行记录。", { exact: true }).waitFor();
        await initiator.getByRole("dialog").getByRole("button", { name: "返回", exact: true }).click();
        await initiator.locator("[data-run-controls-readonly]").waitFor();
        assert.equal(await initiator.getByRole("button", { name: "取消运行", exact: true }).count(), 0);
        console.log(JSON.stringify({ stage: "run-control-browser", unrelatedAdminReadonly: true, ownerPauseResume: true, initiatorControl: true, revokedOpenDialogDisabled: true }));
      } finally {
        await peerContext.close(); await memberContext.close();
        await remote({ action: "finish_run_controls", fixture, login });
      }
    }
    if (verifyWorkflowRevision) {
      const workflow = fixture.workflows.find(flow => flow.flowType === "control");
      const editorUrl = `${base}#/flows/workflow/${workflow.id}/editor`;
      const second = await context.newPage();
      second.setDefaultTimeout(15000);
      second.on("pageerror", error => errors.push(error.message));
      const read = () => page.evaluate(async id => {
        const input = encodeURIComponent(JSON.stringify({ json: { id } }));
        const response = await fetch(`/api/trpc/workflow.get?input=${input}`);
        const payload = await response.json();
        if (!response.ok || payload.error) throw new Error("Cannot inspect owned workflow");
        return payload.result.data.json;
      }, workflow.id);
      const changeNode = async (target, name) => {
        await target.getByLabel("定位并配置节点").selectOption("review");
        await target.getByLabel("节点名称", { exact: true }).fill(name);
      };
      try {
        await page.goto(editorUrl, { waitUntil: "domcontentloaded" });
        await second.goto(editorUrl, { waitUntil: "domcontentloaded" });
        await page.locator("[data-workflow-editor]").waitFor();
        await second.locator("[data-workflow-editor]").waitFor();
        const listLoaded = second.waitForResponse(row => row.url().includes("workflow.page") && row.status() === 200);
        await second.getByLabel("展开流程列表", { exact: true }).click();
        await listLoaded;
        await second.getByLabel("收起流程列表", { exact: true }).click();
        const original = await read();
        await changeNode(page, "甲页已保存");
        let response = page.waitForResponse(row => row.url().includes("workflow.update") && row.request().method() === "POST");
        await page.getByRole("button", { name: /^保存草稿$/ }).click();
        assert.equal((await response).status(), 200);
        await changeNode(second, "乙页未保存");
        response = second.waitForResponse(row => row.url().includes("workflow.update") && row.request().method() === "POST");
        await second.getByRole("button", { name: /^保存草稿$/ }).click();
        assert.equal((await response).status(), 409);
        const conflict = second.getByRole("dialog");
        await conflict.getByText("流程已被更新，当前修改已保留", { exact: true }).waitFor();
        const current = await read();
        assert.equal(current.definition.nodes.find(node => node.id === "review").name, "甲页已保存");
        assert.equal(current.definitionVersion, original.definitionVersion + 1);
        const downloaded = second.waitForEvent("download");
        await conflict.getByRole("button", { name: "导出我的修改", exact: true }).click();
        const exportPath = path.join(directory, "conflicting-draft.json");
        await (await downloaded).saveAs(exportPath);
        const exported = JSON.parse(fs.readFileSync(exportPath, "utf8"));
        assert.equal(exported.workflow.definition.nodes.find(node => node.id === "review").name, "乙页未保存");
        await conflict.getByRole("button", { name: "保留并继续编辑", exact: true }).click();
        assert.equal(await second.getByLabel("节点名称", { exact: true }).inputValue(), "乙页未保存");
        response = second.waitForResponse(row => row.url().includes("workflow.update") && row.request().method() === "POST");
        await second.getByRole("button", { name: /^保存草稿$/ }).click();
        assert.equal((await response).status(), 409);
        await conflict.getByRole("button", { name: "读取最新版本并替换画布", exact: true }).click();
        await conflict.waitFor({ state: "hidden" });
        await changeNode(second, "乙页合并后保存");
        response = second.waitForResponse(row => row.url().includes("workflow.update") && row.request().method() === "POST");
        await second.getByRole("button", { name: /^保存草稿$/ }).click();
        assert.equal((await response).status(), 200);
        const merged = await read();
        assert.equal(merged.definition.nodes.find(node => node.id === "review").name, "乙页合并后保存");
        assert.equal(merged.definitionVersion, original.definitionVersion + 2);
        await second.screenshot({ path: path.join(directory, "workflow-revision-resolved.png"), fullPage: true });
        console.log(JSON.stringify({ stage: "workflow-revision-browser", stalePageDenied: true, staleListCached: true, draftPreserved: true, exportPreserved: true, continuedEditsPreserved: true, explicitReload: true, saveAfterReload: true }));
      } finally { await second.close(); }
    }
    if (verifyLoopPolicy) {
      await page.goto(`${base}#/flows/workflow/${fixture.loopWorkflowId}/editor`, { waitUntil: "domcontentloaded" });
      await page.locator("[data-workflow-editor]").waitFor();
      await page.getByLabel("定位并配置连线").selectOption("back");
      await page.locator("[data-loop-policy-editor]").waitFor();
      assert.equal(await page.getByLabel("启用循环返回上限").isChecked(), true);
      await page.getByLabel("最多返回次数").fill("");
      await page.locator("[data-workflow-draft-error]").waitFor();
      assert.equal(await page.getByLabel("最多返回次数").inputValue(), "");
      assert.equal(await page.getByLabel("最多返回次数").getAttribute("aria-invalid"), "true");
      assert.equal(await page.getByRole("button", { name: /^保存草稿$/ }).isDisabled(), true);
      assert.equal(await page.getByRole("button", { name: "发布", exact: true }).isDisabled(), true);
      const writes = [];
      const observeWrite = request => { if (request.method() === "POST" && /workflow\.(update|publish|run)/.test(request.url())) writes.push(request.url()); };
      page.on("request", observeWrite);
      await page.keyboard.press("Control+s");
      await page.getByText(/请修正后再保存、发布或运行/).last().waitFor();
      assert.equal(writes.length, 0);
      page.off("request", observeWrite);
      await page.getByLabel("最多返回次数").fill("0");
      assert.equal(await page.getByLabel("最多返回次数").inputValue(), "0");
      await page.getByText("请输入 1–1000 之间的整数；当前输入尚未保存。", { exact: true }).waitFor();
      await page.getByLabel("最多返回次数").fill("1001");
      assert.equal(await page.getByLabel("最多返回次数").inputValue(), "1001");
      await page.getByRole("button", { name: "更多操作", exact: true }).click();
      assert.equal(await page.getByRole("menuitem", { name: "运行控制流程", exact: true }).getAttribute("aria-disabled"), "true");
      await page.keyboard.press("Escape");
      await page.getByLabel("定位并配置连线").selectOption("back");
      assert.equal(await page.getByLabel("最多返回次数").inputValue(), "1001");
      await page.screenshot({ path: path.join(directory, "loop-invalid-draft.png"), fullPage: true });
      await page.getByLabel("最多返回次数").fill("4");
      assert.equal(await page.getByLabel("最多返回次数").inputValue(), "4");
      await page.locator("[data-workflow-draft-error]").waitFor({ state: "hidden" });
      await page.getByLabel("锁定配置面板", { exact: true }).click();
      assert.equal(await page.getByLabel("最多返回次数").isDisabled(), true);
      assert.equal(await page.getByLabel("启用循环返回上限").isDisabled(), true);
      await page.getByLabel("解除面板锁定", { exact: true }).click();
      await page.getByLabel("最小化面板", { exact: true }).click();
      assert.equal(await page.locator("[data-loop-policy-editor]").isVisible(), false);
      await page.getByLabel("恢复配置面板", { exact: true }).click();
      await page.locator("[data-loop-policy-editor]").waitFor();
      let saved = page.waitForResponse(response => response.url().includes("workflow.update") && response.request().method() === "POST" && response.status() === 200);
      await page.getByRole("button", { name: /^保存草稿$/ }).click();
      await saved;
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.locator("[data-workflow-editor]").waitFor();
      await page.getByLabel("定位并配置连线").selectOption("back");
      await page.getByLabel("最多返回次数").waitFor();
      assert.equal(await page.getByLabel("最多返回次数").inputValue(), "4");
      await page.screenshot({ path: path.join(directory, "loop-policy-editor.png"), fullPage: true });
      await page.getByLabel("启用循环返回上限").uncheck();
      await page.getByLabel("启用循环返回上限").check();
      await page.getByLabel("最多返回次数").fill("3");
      saved = page.waitForResponse(response => response.url().includes("workflow.update") && response.request().method() === "POST" && response.status() === 200);
      await page.getByRole("button", { name: /^保存草稿$/ }).click();
      await saved;
      await page.setViewportSize({ width: 390, height: 844 });
      await page.getByLabel("定位并配置连线").selectOption("back");
      await page.locator("[data-workflow-inspector-header] h2").waitFor();
      await page.waitForFunction(() => document.activeElement?.textContent?.trim() === "配置信息");
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true);
      await page.screenshot({ path: path.join(directory, "loop-policy-mobile.png"), fullPage: true });
      await page.setViewportSize({ width: 1440, height: 1000 });
      console.log(JSON.stringify({ stage: "loop-policy-browser", enabledLoaded: true, editableLimit: true, disableEnable: true, savedAndReloaded: true, invalidDraftPreserved: true, emptyThenType: true, invalidSavePublishRunBlocked: true, shortcutNoWrite: true, panelLock: true, minimizeRestore: true, mobileFocus: true }));
    }
    for (const workflow of fixture.workflows.filter(flow => ["state", "control", "data"].includes(flow.flowType))) {
      await page.goto(`${base}#/flows/workflow/${workflow.id}/editor`, {
        waitUntil: "domcontentloaded",
      });
      await page.locator("[data-workflow-editor]").waitFor();
      await page.screenshot({
        path: path.join(directory, `${workflow.flowType}-canvas.png`),
        fullPage: true,
      });
      const nodeId = workflow.flowType === "data" ? "source" : "review";
      await page.locator(`.react-flow__node[data-id="${nodeId}"]`).click();
      await page.locator("[data-workflow-inspector]").waitFor();
      const inspector = page.locator("[data-workflow-inspector]");
      const tablist = inspector.getByRole("tablist");
      if (verifyUpdated && workflow.flowType === "data") {
        await expect(tablist).toHaveCount(0);
        const resource = inspector.getByRole("combobox").filter({
          has: page.getByRole("option", { name: /^界面验收订单/ }),
        });
        await expect(resource).toBeVisible();
        await expect(inspector.getByLabel("读取行数上限", { exact: true })).toHaveValue("10");
      } else if (verifyUpdated) {
        assert.equal(
          await inspector
            .getByRole("button", { name: "预览候选人", exact: true })
            .count(),
          0
        );
        const active = tablist.getByRole("tab", { selected: true });
        assert.equal(await active.getAttribute("tabindex"), "0");
        await active.focus();
        await page.keyboard.press("End");
        assert.equal(
          await tablist.getByRole("tab", { selected: true }).innerText(),
          "高级配置"
        );
        await page.keyboard.press("Home");
        await page.keyboard.press("ArrowRight");
        assert.equal(
          await tablist.getByRole("tab", { selected: true }).innerText(),
          "处理人"
        );
        await page.keyboard.press("ArrowLeft");
        assert.equal(
          await inspector.getByRole("tabpanel").getAttribute("aria-labelledby"),
          await tablist.getByRole("tab", { selected: true }).getAttribute("id")
        );
      }
      await page
        .getByText("操作节点处理人方式无效。", { exact: true })
        .waitFor({ state: "hidden" });
      await page.screenshot({
        path: path.join(directory, `${workflow.flowType}-inspector.png`),
        fullPage: true,
      });
      console.log(
        JSON.stringify({
          stage: "inspector",
          flowType: workflow.flowType,
          text: (
            await page.locator("[data-workflow-inspector]").innerText()
          ).slice(0, 5000),
        })
      );
      if (workflow.flowType !== "data") {
        await page.getByRole("tab", { name: "处理人", exact: true }).click();
        await page
          .getByText(new RegExp("已停用处理人_" + tag))
          .first()
          .waitFor();
        await page
          .getByRole("button", { name: "预览候选人", exact: true })
          .click();
        await page
          .getByText(new RegExp("界面隔离验收_" + tag + "（"))
          .first()
          .waitFor();
        if (verifyUpdated) {
          assert(
            (await inspector.innerText()).includes("已使用兜底：流程所有者")
          );
          assert(!(await inspector.innerText()).includes("已使用兜底：owner"));
          await inspector
            .locator("[data-workflow-inspector-content]")
            .evaluate(element => {
              element.scrollTop = element.scrollHeight;
            });
          const tabs = await tablist.boundingBox(),
            viewport = await inspector
              .locator("[data-workflow-inspector-content]")
              .boundingBox();
          assert(
            tabs.y >= viewport.y - 1 &&
              tabs.y + tabs.height <= viewport.y + viewport.height
          );
        }
        await page.screenshot({
          path: path.join(directory, `${workflow.flowType}-participants.png`),
          fullPage: true,
        });
        console.log(
          JSON.stringify({
            stage: "participants",
            flowType: workflow.flowType,
            text: (
              await page.locator("[data-workflow-inspector]").innerText()
            ).slice(0, 5000),
          })
        );
        await page
          .getByRole("tab", { name: "表单与时限", exact: true })
          .click();
        if (verifyUpdated)
          assert.equal(
            await inspector
              .getByRole("button", { name: "预览候选人", exact: true })
              .count(),
            0
          );
        await page.screenshot({
          path: path.join(directory, `${workflow.flowType}-form.png`),
          fullPage: true,
        });
        if (verifyFormPreview) {
          const preview = inspector.locator("[data-task-form-preview]");
          await preview.locator("summary").click();
          assert.equal(await preview.getByRole("alert").count(), 0);
          assert.equal(await preview.getByLabel("申请说明", { exact: true }).inputValue(), "默认申请说明");
          assert.equal(await preview.getByLabel("申请单号", { exact: true }).evaluate(input => input.readOnly), true);
          const writes = [];
          const track = request => { if (request.method() === "POST") writes.push(request.url()); };
          page.on("request", track);
          await preview.getByLabel("申请说明", { exact: true }).fill("");
          await preview.getByLabel("订单金额", { exact: true }).fill("1");
          await preview.getByRole("button", { name: "检查试填内容", exact: true }).click();
          await preview.getByText("还有 2 项需要修正。", { exact: true }).waitFor();
          assert.equal(await preview.getByLabel("订单金额", { exact: true }).getAttribute("aria-invalid"), "true");
          const errorId = await preview.getByLabel("订单金额", { exact: true }).getAttribute("aria-describedby");
          assert(errorId && await preview.locator(`[id="${errorId}"]`).isVisible());
          await preview.getByLabel("申请说明", { exact: true }).fill("预览试填说明");
          await preview.getByLabel("订单金额", { exact: true }).fill("50");
          await preview.getByLabel("申请类别", { exact: true }).selectOption("urgent");
          await preview.getByLabel("采购", { exact: true }).check();
          await preview.getByLabel("已确认资料", { exact: true }).check();
          await preview.getByText("试填校验通过。", { exact: true }).waitFor();
          await preview.getByRole("button", { name: "恢复默认值", exact: true }).click();
          assert.equal(await preview.getByLabel("订单金额", { exact: true }).inputValue(), "");
          assert.equal(await preview.getByLabel("申请类别", { exact: true }).inputValue(), "normal");
          assert.equal(await preview.getByLabel("采购", { exact: true }).isChecked(), false);
          assert.equal(await preview.getByRole("alert").count(), 0);
          assert.deepEqual(writes, []);
          page.off("request", track);
          await page.screenshot({ path: path.join(directory, `${workflow.flowType}-form-preview.png`), fullPage: true });
          if (workflow.flowType === "state") {
            await page.setViewportSize({ width: 390, height: 844 });
            await preview.scrollIntoViewIfNeeded();
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true);
            await page.screenshot({ path: path.join(directory, "form-preview-mobile.png"), fullPage: true });
            await page.setViewportSize({ width: 1440, height: 1000 });
          }
          await preview.locator("summary").click();
          console.log(JSON.stringify({ stage: "form-preview-browser", flowType: workflow.flowType, localOnly: true, requiredAndBounds: true, typedChoices: true, readonlyDefault: true, reset: true }));
        }
        await page
          .getByRole("tab", { name: "结果与分支", exact: true })
          .click();
        if (verifyUpdated)
          assert((await inspector.innerText()).includes("拒绝即取消实例"));
      }
    }
    if (verifyTaskDraft) {
      const workflow = fixture.workflows.find(flow => flow.flowType === "state");
      await page.goto(`${base}#/flows/workflow/${workflow.id}/editor`, { waitUntil: "domcontentloaded" });
      await page.locator("[data-workflow-editor]").waitFor();
      await page.getByRole("link", { name: "已启动流程", exact: true }).click();
      await page.locator("[data-workbench-view-navigation]").waitFor();
      await page.evaluate(() => history.back());
      await page.locator("[data-workflow-editor]").waitFor();
      await page.locator('.react-flow__node[data-id="review"]').click();
      const name = page.getByLabel("节点名称", { exact: true });
      const original = await name.inputValue();
      await name.fill(`${original}未保存导航校验`);
      await page.getByRole("link", { name: "流程设计", exact: true }).click();
      const warning = page.getByRole("dialog", { name: "离开前保留流程修改", exact: true });
      await warning.getByRole("button", { name: "继续编辑", exact: true }).click();
      assert.equal(await name.inputValue(), `${original}未保存导航校验`);
      await page.evaluate(() => history.forward());
      await warning.waitFor();
      await expect(page).toHaveURL(new RegExp(`/workflow/${workflow.id}/editor$`));
      await warning.getByRole("button", { name: "继续编辑", exact: true }).click();
      assert.equal(await name.inputValue(), `${original}未保存导航校验`);
      await page.evaluate(() => history.forward());
      await warning.getByRole("button", { name: "丢弃修改并离开", exact: true }).click();
      await page.locator("[data-workbench-view-navigation]").waitFor();
      await expect(page).toHaveURL(/#\/runs\/workbench$/);
      await page.evaluate(() => history.back());
      await page.locator("[data-workflow-editor]").waitFor();
      await page.locator('.react-flow__node[data-id="review"]').click();
      assert.equal(await name.inputValue(), original);
      console.log(JSON.stringify({ stage: "canvas-history-browser", internalCancelPreserved: true, forwardCancelPreserved: true, discardExplicit: true, backStillWorks: true }));
    }
    if (verifyFormPreview) {
      for (const workflow of fixture.workflows.filter(flow => ["state", "control"].includes(flow.flowType))) {
        await remote({ action: "start_form_task", fixture, login, workflowId: workflow.id });
        await page.goto(`${base}#/runs/workbench`, { waitUntil: "domcontentloaded" });
        await page.waitForFunction(() => document.querySelector("[data-workbench-view-navigation]") || document.body.textContent.includes("页面内容未能加载"));
        if (await page.getByRole("button", { name: "刷新页面", exact: true }).count()) {
          console.log(JSON.stringify({ stage: "workbench-load-recovery", diagnostics }));
          await page.getByRole("button", { name: "刷新页面", exact: true }).click();
        }
        if (verifyTaskDraft) {
          await page.getByRole("link", { name: "流程设计", exact: true }).click();
          await page.locator("[data-aiflow-business-center]").waitFor();
          await page.getByRole("link", { name: "已启动流程", exact: true }).click();
          await page.locator("[data-workbench-view-navigation]").waitFor();
        }
        await page.locator("[data-workbench-view-navigation]").getByRole("button", { name: "待办", exact: true }).click();
        await page.getByLabel("搜索流程、任务节点或发起人", { exact: true }).fill(workflow.name);
        const row = page.getByRole("row").filter({ hasText: workflow.name });
        await row.getByRole("button", { name: "详情", exact: true }).click();
        const drawer = page.getByRole("dialog");
        await drawer.getByLabel("订单金额", { exact: true }).waitFor();
        if (verifyTaskDraft) {
          await drawer.getByRole("button", { name: "关闭", exact: true }).focus();
          await page.keyboard.press("Shift+Tab");
          assert.equal(await drawer.evaluate(element => element.contains(document.activeElement)), true);
        }
        assert.equal(await drawer.getByLabel("申请说明", { exact: true }).inputValue(), "默认申请说明");
        assert.equal(await drawer.getByLabel("申请单号", { exact: true }).inputValue(), "FORM-01");
        assert.equal(await drawer.getByLabel("申请单号", { exact: true }).evaluate(input => input.readOnly), true);
        const submit = drawer.getByRole("button", { name: /^提交/ });
        assert.equal(await submit.isDisabled(), true);
        if (verifyTaskLayout) {
          const body = drawer.locator(".task-body"), actions = drawer.locator("[data-task-actions]");
          await expect(submit).toBeInViewport({ ratio: 1 });
          assert.equal(await drawer.locator("[data-task-assignment]").evaluate(element => element.open), false);
          await actions.locator(".task-feedback").click();
          await expect(drawer.getByLabel("订单金额", { exact: true })).toBeFocused();
          const errorId = await drawer.getByLabel("订单金额", { exact: true }).getAttribute("aria-describedby");
          assert(errorId && await drawer.locator(`[id="${errorId}"]`).count() === 1);
          await body.evaluate(element => { element.scrollTop = element.scrollHeight; });
          await expect(submit).toBeInViewport({ ratio: 1 });
          await expect(drawer.getByRole("button", { name: "关闭", exact: true })).toBeInViewport({ ratio: 1 });
          await page.setViewportSize({ width: 390, height: 844 });
          await expect(drawer).toHaveCSS("height", "844px");
          await expect(submit).toBeInViewport({ ratio: 1 });
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
          await page.screenshot({ path: path.join(directory, `${workflow.flowType}-task-layout-mobile.png`), fullPage: true });
          await page.setViewportSize({ width: 1440, height: 1000 });
          await expect(drawer).toHaveCSS("height", "1000px");
          await body.evaluate(element => { element.scrollTop = 0; });
          const first = await drawer.getByLabel("申请说明", { exact: true }).boundingBox();
          assert(first && first.y < 500, "主表单仍未进入桌面首屏上半部分");
          await page.screenshot({ path: path.join(directory, `${workflow.flowType}-task-layout-desktop.png`), fullPage: true });
          console.log(JSON.stringify({ stage: "task-layout-browser", flowType: workflow.flowType, formPrioritized: true, footerAlwaysVisible: true, headerAlwaysVisible: true, mobileWithinViewport: true, errorFocusAndDescription: true }));
        }
        await drawer.getByLabel("订单金额", { exact: true }).fill("1");
        await drawer.getByLabel("申请说明", { exact: true }).focus();
        await drawer.getByText("表单字段“订单金额”低于最小值。", { exact: true }).waitFor();
        assert.equal(await submit.isDisabled(), true);
        if (verifyTaskDraft) {
          assert.equal(await page.evaluate(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true }))), false);
          await page.keyboard.press("Escape");
          const warning = page.getByRole("alertdialog", { name: "放弃未提交的填写？", exact: true });
          await warning.waitFor();
          await warning.getByRole("button", { name: "继续填写", exact: true }).click();
          await warning.waitFor({ state: "hidden" });
          assert.equal(await drawer.getByLabel("订单金额", { exact: true }).inputValue(), "1");
          await drawer.getByRole("button", { name: "关闭", exact: true }).click();
          await warning.getByRole("button", { name: "放弃填写", exact: true }).click();
          await drawer.waitFor({ state: "hidden" });
          await expect(row.getByRole("button", { name: "详情", exact: true })).toBeFocused({ timeout: 5000 });
          await row.getByRole("button", { name: "详情", exact: true }).click();
          await drawer.getByLabel("订单金额", { exact: true }).waitFor();
          assert.equal(await drawer.getByLabel("订单金额", { exact: true }).inputValue(), "");
          await drawer.getByLabel("订单金额", { exact: true }).fill("1");
          const beforeBack = await page.evaluate(() => ({ length: history.length, position: history.state.aiflowNavigationPosition }));
          await page.evaluate(() => history.back());
          await warning.waitFor();
          await expect(page).toHaveURL(/#\/runs\/workbench$/);
          await warning.getByRole("button", { name: "继续填写", exact: true }).click();
          assert.equal(await drawer.getByLabel("订单金额", { exact: true }).inputValue(), "1");
          assert.deepEqual(await page.evaluate(() => ({ length: history.length, position: history.state.aiflowNavigationPosition })), beforeBack);
          await page.evaluate(() => history.back());
          await warning.getByRole("button", { name: "放弃填写", exact: true }).click();
          await page.locator("[data-aiflow-business-center]").waitFor();
          await expect(page).toHaveURL(/#\/flows$/);
          await page.evaluate(() => history.forward());
          await page.locator("[data-workbench-view-navigation]").waitFor();
          await expect(page).toHaveURL(/#\/runs\/workbench$/);
          await page.locator("[data-workbench-view-navigation]").getByRole("button", { name: "待办", exact: true }).click();
          await page.getByLabel("搜索流程、任务节点或发起人", { exact: true }).fill(workflow.name);
          await row.getByRole("button", { name: "详情", exact: true }).click();
          await drawer.getByLabel("订单金额", { exact: true }).waitFor();
          assert.equal(await drawer.getByLabel("订单金额", { exact: true }).inputValue(), "");
          console.log(JSON.stringify({ stage: "task-history-browser", flowType: workflow.flowType, backCancelPreserved: true, historyNotDuplicated: true, discardExplicit: true, forwardStillWorks: true }));
          console.log(JSON.stringify({ stage: "task-draft-browser", flowType: workflow.flowType, focusContained: true, escapeConfirm: true, cancelPreserved: true, discardExplicit: true, refreshProtected: true, openerFocusRestored: true }));
        }
        await drawer.getByLabel("订单金额", { exact: true }).fill("50");
        await drawer.getByLabel("申请说明", { exact: true }).fill("真实办理校验");
        await drawer.getByLabel("申请类别", { exact: true }).selectOption("urgent");
        await drawer.getByLabel("采购", { exact: true }).check();
        await drawer.getByLabel("已确认资料", { exact: true }).check();
        assert.equal(await submit.isEnabled(), true);
        if (verifyTaskLayout) {
          const extras = drawer.locator("[data-task-extra]"), names = extras.getByLabel("处理结果字段名称", { exact: true }), values = extras.getByLabel("处理结果字段值", { exact: true });
          await extras.locator("summary").click();
          assert.equal(await names.count(), 0, "配置字段仍可通过补充字段重复编辑");
          await extras.getByRole("button", { name: /添加处理结果字段/ }).click();
          await names.nth(0).fill("reference");
          await values.nth(0).fill("补充记录");
          await expect(submit).toBeDisabled();
          await extras.getByRole("alert").waitFor();
          assert.equal(await drawer.getByLabel("申请单号", { exact: true }).inputValue(), "FORM-01");
          assert.equal(await drawer.getByLabel("申请单号", { exact: true }).getAttribute("aria-invalid"), "false");
          await names.nth(0).fill("extra_note");
          await extras.getByRole("button", { name: /添加处理结果字段/ }).click();
          await names.nth(1).fill("extra_note");
          await values.nth(1).fill("导航验收");
          await extras.locator("summary").click();
          await drawer.locator("[data-task-actions] .task-feedback").click();
          await expect(names.nth(1)).toBeFocused();
          assert.equal(await names.nth(1).getAttribute("aria-invalid"), "true");
          await names.nth(1).fill("extra_tag");
          await expect(submit).toBeEnabled();
          await extras.locator("summary").click();
          assert.equal(await drawer.getByLabel("订单金额", { exact: true }).inputValue(), "50");
          await page.setViewportSize({ width: 390, height: 844 });
          await expect(drawer).toHaveCSS("height", "844px");
          await expect(submit).toBeInViewport({ ratio: 1 });
          await drawer.locator(".task-body").evaluate(element => { element.scrollTop = element.scrollHeight; });
          await expect(submit).toBeInViewport({ ratio: 1 });
          await page.screenshot({ path: path.join(directory, `${workflow.flowType}-task-ready-mobile.png`), fullPage: true });
          await page.setViewportSize({ width: 1440, height: 1000 });
          await expect(drawer).toHaveCSS("height", "1000px");
          console.log(JSON.stringify({ stage: "task-extra-fields-browser", flowType: workflow.flowType, configuredFieldsProtected: true, duplicateBlocked: true, exactErrorFocused: true, correctionsPreserved: true, readyActionVisible: true }));
          if (workflow.flowType === "state") {
            const claimed = page.waitForResponse(response => response.url().includes("task.claim") && response.request().method() === "POST" && response.status() === 200);
            await drawer.getByRole("button", { name: "仅领取，稍后处理", exact: true }).click();
            await claimed;
            await drawer.getByRole("button", { name: "仅领取，稍后处理", exact: true }).waitFor({ state: "hidden" });
            assert.equal(await drawer.getByLabel("订单金额", { exact: true }).inputValue(), "50");
            assert.equal(await drawer.getByLabel("申请说明", { exact: true }).inputValue(), "真实办理校验");
            assert.equal(await values.nth(0).inputValue(), "补充记录");
            assert.equal(await values.nth(1).inputValue(), "导航验收");
            await expect(submit).toBeEnabled();
            console.log(JSON.stringify({ stage: "task-claim-draft-browser", fieldsPreserved: true, extrasPreserved: true, readyToComplete: true }));
          }
        }
        await page.screenshot({ path: path.join(directory, `${workflow.flowType}-actual-task-form.png`), fullPage: true });
        const executed = page.waitForResponse(response => /task\.(execute|complete)/.test(response.url()) && response.request().method() === "POST" && response.status() === 200);
        let removeSubmissionRoute = async () => {};
        if (verifyTaskDraft) {
          let releaseSubmission;
          const gate = new Promise(resolve => { releaseSubmission = resolve; });
          const pattern = /\/api\/trpc\/task\.(execute|complete)/;
          const routeErrors = [];
          const hold = async route => { if (route.request().method() === "POST") await gate; await route.continue().catch(error => routeErrors.push(error.message)); };
          await page.route(pattern, hold);
          removeSubmissionRoute = async () => { await page.unroute(pattern, hold); assert.deepEqual(routeErrors, []); };
          try {
            await submit.click();
            await page.waitForFunction(() => document.querySelector("[data-task-drawer] button")?.disabled === true);
            assert.equal(await drawer.getByLabel("订单金额", { exact: true }).isDisabled(), true);
            await page.keyboard.press("Escape");
            assert.equal(await drawer.isVisible(), true);
            assert.equal(await page.getByRole("alertdialog").count(), 0);
            const position = await page.evaluate(() => history.state.aiflowNavigationPosition);
            await page.evaluate(() => history.back());
            await page.waitForFunction(expected => location.hash === "#/runs/workbench" && JSON.stringify(history.state.aiflowNavigationPosition) === JSON.stringify(expected), position);
            assert.equal(await drawer.isVisible(), true);
            assert.equal(await drawer.getByLabel("订单金额", { exact: true }).inputValue(), "50");
            assert.equal(await page.getByRole("alertdialog").count(), 0);
            console.log(JSON.stringify({ stage: "task-submitting-browser", flowType: workflow.flowType, fieldsLocked: true, closeBlocked: true, backBlocked: true }));
          } finally { releaseSubmission(); }
        } else await submit.click();
        await executed;
        await removeSubmissionRoute();
        await drawer.waitFor({ state: "hidden" });
        console.log((await remote({ action: "verify_form_task", fixture, login, extraFields: verifyTaskLayout ? { extra_note: "补充记录", extra_tag: "导航验收" } : undefined })).trim());
        console.log(JSON.stringify({ stage: "actual-task-form-browser", flowType: workflow.flowType, matchesPreview: true, boundsBlockSubmission: true, completed: true }));
      }
    }
    await page.goto(`${base}#/system/identity`, { waitUntil: "domcontentloaded" });
    await page
      .getByPlaceholder("搜索姓名、账号或邮箱", { exact: true })
      .fill(login.username);
    await page
      .getByRole("button")
      .filter({ hasText: login.username })
      .first()
      .click();
    await page
      .getByText(/^直接角色/)
      .first()
      .waitFor();
    if (verifySources) {
      await page
        .getByText("管理员账号自带全部全局权限，撤销角色不会移除这些权限。", {
          exact: true,
        })
        .waitFor();
      assert.equal(
        await page.getByText("账号内置：管理员", { exact: true }).count(),
        8
      );
    }
    await page.screenshot({
      path: path.join(directory, "identity.png"),
      fullPage: true,
    });
    console.log(
      JSON.stringify({
        stage: "identity",
        text: (await page.locator("body").innerText()).slice(0, 3500),
        errors,
      })
    );
    const userPermissions = page.getByRole("dialog", { name: "用户权限与来源", exact: true });
    await expect(userPermissions).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(userPermissions).toBeHidden();
    await page.getByRole("button", { name: "新增用户", exact: true }).click();
    await page.getByRole("dialog").waitFor();
    await page.screenshot({
      path: path.join(directory, "create-account.png"),
      fullPage: true,
    });
    console.log(
      JSON.stringify({
        stage: "create-account",
        text: await page.getByRole("dialog").innerText(),
      })
    );
    if (verifyUpdated) {
      const dialog = page.getByRole("dialog"),
        username = dialog.getByLabel("用户名（3–64 位）", { exact: true });
      const displayName = dialog.getByLabel("显示名称", { exact: true }),
        password = dialog.getByLabel("初始密码（至少 12 位）", { exact: true });
      const email = dialog.getByLabel("邮箱（可选）", { exact: true });
      let submissions = 0;
      page.on("request", request => {
        if (
          request.method() === "POST" &&
          request.url().includes("iam.createUser")
        )
          submissions++;
      });
      await username.fill("12invalid");
      await displayName.fill("保留填写_" + tag);
      const newPassword = "Test9_" + randomBytes(24).toString("base64url");
      await password.fill(newPassword);
      await email.fill("fixture@example.com");
      await dialog
        .getByRole("button", { name: "创建账号", exact: true })
        .click();
      assert.equal(
        await username.evaluate(element => element.validity.patternMismatch),
        true
      );
      assert.equal(submissions, 0);
      await username.fill(login.username);
      await dialog
        .getByRole("button", { name: "创建账号", exact: true })
        .click();
      await dialog
        .getByRole("alert")
        .filter({ hasText: "用户名已存在，请更换用户名。" })
        .waitFor();
      assert.equal(await username.inputValue(), login.username);
      assert.equal(await displayName.inputValue(), "保留填写_" + tag);
      assert.equal(await password.inputValue(), newPassword);
      assert.equal(await email.inputValue(), "fixture@example.com");
      await page.setViewportSize({ width: 390, height: 844 });
      const bounds = await dialog.boundingBox();
      assert(
        bounds.x >= 0 &&
          bounds.x + bounds.width <= 390 &&
          bounds.y >= 0 &&
          bounds.y + bounds.height <= 844
      );
      await page.screenshot({
        path: path.join(directory, "create-account-mobile-error.png"),
        fullPage: true,
      });
      console.log(
        JSON.stringify({
          stage: "create-account-validation",
          nativeValidation: true,
          chineseConflict: true,
          fieldsPreserved: true,
          mobileWithinViewport: true,
        })
      );
      const createdUsername = tag + "_created";
      fixture.pendingPeople = [
        { username: createdUsername, name: "保留填写_" + tag },
      ];
      fs.writeFileSync(
        path.join(directory, "fixture.json"),
        JSON.stringify(fixture),
        "utf8"
      );
      await username.fill(createdUsername);
      const createdResponse = page.waitForResponse(
        response =>
          response.request().method() === "POST" &&
          response.url().includes("iam.createUser") &&
          response.ok()
      );
      await dialog
        .getByRole("button", { name: "创建账号", exact: true })
        .click();
      const body = await (await createdResponse).json();
      const created = (Array.isArray(body) ? body[0] : body).result.data.json;
      assert(Number.isInteger(created.userId));
      fixture.people.push({ id: created.userId, username: createdUsername });
      fs.writeFileSync(
        path.join(directory, "fixture.json"),
        JSON.stringify(fixture),
        "utf8"
      );
      await dialog.waitFor({ state: "hidden" });
      console.log(
        JSON.stringify({
          stage: "create-account-retry",
          created: true,
          dialogClosed: true,
        })
      );
    }
    if (verifyStatus) {
      assert(
        verifyUpdated,
        "Status verification requires account creation verification"
      );
      await page.setViewportSize({ width: 1440, height: 1000 });
      const search = page.getByPlaceholder("搜索姓名、账号或邮箱", {
        exact: true,
      });
      await search.fill(login.username);
      await page
        .getByRole("button", {
          name: "更多账号操作：界面隔离验收_" + tag,
          exact: true,
        })
        .click();
      assert.equal(
        await page
          .getByRole("menuitem", { name: "当前登录账号", exact: true })
          .isDisabled(),
        true
      );
      await page.keyboard.press("Escape");
      await search.fill(tag + "_created");
      const more = page.getByRole("button", {
        name: "更多账号操作：保留填写_" + tag,
        exact: true,
      });
      const open = async action => {
        await more.click();
        await page
          .getByRole("menuitem", { name: action + "账号", exact: true })
          .click();
        await page
          .getByRole("heading", { name: "确认" + action + "账号", exact: true })
          .waitFor();
        assert(
          (await page.getByRole("dialog").innerText()).includes(
            tag + "_created"
          )
        );
      };
      await open("停用");
      await page
        .getByRole("dialog")
        .getByRole("button", { name: "取消", exact: true })
        .click();
      await open("停用");
      await page
        .getByRole("dialog")
        .getByRole("button", { name: "确认停用", exact: true })
        .click();
      await page.getByRole("dialog").waitFor({ state: "hidden" });
      await page
        .getByLabel("账号状态", { exact: true })
        .selectOption("disabled");
      await open("启用");
      await page
        .getByRole("dialog")
        .getByRole("button", { name: "确认启用", exact: true })
        .click();
      await page.getByRole("dialog").waitFor({ state: "hidden" });
      await page.getByLabel("账号状态", { exact: true }).selectOption("all");
      await open("停用");
      await remote({ action: "cycle_status", fixture });
      await page
        .getByRole("dialog")
        .getByRole("button", { name: "确认停用", exact: true })
        .click();
      await page
        .getByRole("dialog")
        .getByRole("alert")
        .filter({ hasText: "账号状态已变化" })
        .waitFor();
      await page.screenshot({
        path: path.join(directory, "status-conflict.png"),
        fullPage: true,
      });
      await page
        .getByRole("dialog")
        .getByRole("button", { name: "刷新并重新确认", exact: true })
        .click();
      await page
        .getByRole("dialog")
        .getByRole("button", { name: "确认停用", exact: true })
        .waitFor();
      await page
        .getByRole("dialog")
        .getByRole("button", { name: "确认停用", exact: true })
        .click();
      await page.getByRole("dialog").waitFor({ state: "hidden" });
      console.log(
        JSON.stringify({
          stage: "account-status-confirmation",
          selfActionDisabled: true,
          cancelPreserved: true,
          disableEnable: true,
          staleRevisionDenied: true,
          refreshAndReconfirm: true,
        })
      );
    }
    assert.deepEqual(errors, []);
    if (verifySources) {
      await remote({ action: "grant_identity", fixture });
      await page.setViewportSize({ width: 1440, height: 1000 });
      await requestLogout(page);
      await page
        .getByLabel("用户名", { exact: true })
        .fill(memberLogin.username);
      await page.getByLabel("密码", { exact: true }).fill(memberLogin.password);
      await page
        .getByRole("button", { name: "登录流程引擎", exact: true })
        .click();
      await accountMenu(page).waitFor();
      const identityEntry = page.getByRole("link", { name: "用户与权限", exact: true });
      if (!(await identityEntry.isVisible())) {
        // Login can read the grant while the isolated database clock has moved
        // backwards. Refresh the signed-in account before testing its deep link.
        await expect(async () => {
          await page.reload({ waitUntil: "domcontentloaded" });
          await expect(identityEntry).toBeVisible({ timeout: 1000 });
        }).toPass({ timeout: 20000 });
      }
      await page.goto(`${base}#/system/config`, { waitUntil: "domcontentloaded" });
      await page
        .getByRole("button", { name: "新增用户", exact: true })
        .waitFor();
      assert(page.url().endsWith("#/system/identity"));
      await page
        .getByPlaceholder("搜索姓名、账号或邮箱", { exact: true })
        .fill(memberLogin.username);
      await page
        .getByRole("button")
        .filter({ hasText: memberLogin.username })
        .first()
        .click();
      await page
        .getByText("直接授权：临时身份管理员_" + tag, { exact: true })
        .waitFor();
      await page.screenshot({
        path: path.join(directory, "delegated-identity-manager.png"),
        fullPage: true,
      });
      await page.keyboard.press("Escape");
      await expect(userPermissions).toBeHidden();
      await page.getByRole("link", { name: "组织架构", exact: true }).click();
      await page
        .getByRole("heading", { name: "组织架构管理", exact: true })
        .waitFor();
      console.log(
        JSON.stringify({
          stage: "delegated-identity-manager",
          identityPage: true,
          generalSettingsRedirected: true,
          organizationEntry: true,
        })
      );
      await remote({ action: "revoke_identity", fixture });
      await page.goto(`${base}#/system/identity`, { waitUntil: "domcontentloaded" });
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.locator("[data-aiflow-business-center]").waitFor();
      assert.equal(
        await page.getByRole("link", { name: "系统配置", exact: true }).count(),
        0
      );
      assert.equal(
        await page
          .getByRole("button", { name: "新增用户", exact: true })
          .count(),
        0
      );
      assert.deepEqual(errors, []);
      console.log(
        JSON.stringify({
          stage: "delegated-identity-revoked",
          managementEntryRemoved: true,
        })
      );
    }
    if (verifyProjectPaging)
      assert.equal(requests.some(url => /(?:\/|,)project\.list(?:\?|,|$)/.test(url)), false, "浏览器仍在读取全量项目列表");
    assert.deepEqual(errors, []);
  } catch (error) {
    if (typeof diagnostics !== "undefined") fs.writeFileSync(path.join(directory, "browser-diagnostics.json"), JSON.stringify(diagnostics), "utf8");
    const page = browser?.contexts()[0]?.pages()[0];
    if (page) {
      await page.screenshot({ path: path.join(directory, "failure.png"), fullPage: true }).catch(() => {});
      const diagnostic = await page.evaluate(() => ({ url: location.href, activeElement: { tag: document.activeElement?.tagName, text: document.activeElement?.textContent?.slice(0, 120), label: document.activeElement?.getAttribute("aria-label") },
        controls: [...document.querySelectorAll("input,button,[role='combobox']")].map(element => ({ tag: element.tagName, role: element.getAttribute("role"), label: element.getAttribute("aria-label"), labelledBy: element.getAttribute("aria-labelledby"), placeholder: element.getAttribute("placeholder"), visible: Boolean(element.getClientRects().length) })),
      })).catch(() => null);
      fs.writeFileSync(path.join(directory, "failure-controls.json"), JSON.stringify(diagnostic), "utf8");
    }
    throw error;
  } finally {
    if (browser) await browser.close();
    if (fixture)
      console.log((await remote({ action: "cleanup", fixture, login })).trim());
  }
})().catch(error => {
  console.error(error.stack || error.message);
  process.exitCode = 1;
});
