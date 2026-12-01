const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const mysql = require("mysql2/promise");
const { chromium, expect: playwrightExpect } = require("../tests/automation/e2e/node_modules/@playwright/test");
const { acceptanceDatabaseTarget, acceptanceLogin } = require("./acceptance-target.cjs");

const expect = playwrightExpect.configure({ timeout: 45_000 });
const { base, username, password } = acceptanceLogin(process.env);
acceptanceDatabaseTarget(process.env);
const database = new URL(process.env.DATABASE_URL);
assert.equal(new URL(base).hostname, "127.0.0.1", "该验收只连接本机隔离应用");
assert.equal(database.hostname, "127.0.0.1", "该验收只连接本机隔离数据库");
assert.match(database.pathname, /^\/(flow_ci|flow_test_[a-f0-9]{12})$/, "需要本轮独立的验收库");
const code = process.env.FLOW_ACCEPTANCE_SCENARIO_PROJECT_CODE;
assert.match(code ?? "", /^SCENE[A-F0-9]{12}$/, "需要本轮生成的业务代号");
const login = { username, password };

function readReply(payload, name, status) {
  assert.ok(status >= 200 && status < 300 && !payload.error, `${name} HTTP ${status}`);
  return payload.result.data.json;
}

async function createProject() {
  async function post(name, input, cookie) {
    const headers = { "content-type": "application/json", origin: base };
    if (cookie) headers.cookie = cookie;
    const reply = await fetch(`${base}/api/trpc/${name}`, {
      method: "POST", headers, body: JSON.stringify({ json: input }), signal: AbortSignal.timeout(15_000),
    });
    return { result: readReply(await reply.json(), name, reply.status), cookie: reply.headers.getSetCookie()[0]?.split(";", 1)[0] };
  }
  const session = await post("auth.login", login);
  assert.ok(session.cookie, "验收应用没有返回登录会话");
  try {
    const { result } = await post("project.create", { code, name: `业务回执场景验收 ${code}` }, session.cookie);
    assert.match(result.id, /^[A-Za-z0-9_-]+$/);
    console.log(result.id);
  } finally {
    await post("auth.logout", null, session.cookie);
  }
}

function definition(resolution) {
  return {
    schemaVersion: 1, viewport: { x: 0, y: 0, zoom: 1 }, settings: {},
    nodes: [
      { id: "start", type: "start", name: "接收报警", position: { x: 0, y: 120 }, config: { businessKeyInput: "alarmId" } },
      { id: "end", type: "end", name: "结案", position: { x: 320, y: 120 },
        config: { resultTemplate: { alarmId: "{{input.alarmId}}", resolution } } },
    ],
    edges: [{ id: "start-end", sourceNodeId: "start", targetNodeId: "end" }],
  };
}

async function addNewerReceipts({ projectId, workflowId, attemptId, definitionVersion }, size) {
  // Add only synthetic history to the exact workflow that the browser just ran.
  const connection = await mysql.createConnection(database.href);
  const ids = Array.from({ length: size }, () => [randomUUID()]);
  try {
    const [result] = await connection.query(`
      INSERT INTO workflow_test_scenario_run
        (id, scenarioId, scenarioRevision, workflowId, flowType, definitionVersion,
         scenarioName, inputJson, assertionsJson, requestedByUserId, resultJson, createdAt)
      SELECT fixture.id, s.scenarioId, s.scenarioRevision, s.workflowId, s.flowType, s.definitionVersion,
             '新版历史夹具', s.inputJson, s.assertionsJson, s.requestedByUserId, s.resultJson,
             DATE_ADD(UTC_TIMESTAMP(3), INTERVAL 1 SECOND)
        FROM workflow_test_scenario_run s
        JOIN workflow w ON w.id=s.workflowId
        JOIN flow_project p ON p.id=w.projectId
        CROSS JOIN JSON_TABLE(?, '$[*]' COLUMNS (id VARCHAR(36) PATH '$[0]')) fixture
       WHERE s.id=? AND s.workflowId=? AND s.definitionVersion=? AND s.resultJson IS NOT NULL
         AND w.projectId=? AND p.code=?`,
    [JSON.stringify(ids), attemptId, workflowId, definitionVersion, projectId, code]);
    assert.equal(result.affectedRows, size);
  } finally {
    await connection.end();
  }
}

async function verify() {
  const projectId = process.env.FLOW_WORKFLOW_SCENARIO_PROJECT_ID;
  assert.match(projectId ?? "", /^[A-Za-z0-9_-]+$/, "应用须启用本轮专用场景项目");
  const browser = await chromium.launch({ channel: process.env.FLOW_BROWSER_CHANNEL || undefined });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "zh-CN", reducedMotion: "reduce" });
  const page = await context.newPage();
  const reviewer = await context.newPage();
  const issues = [];
  for (const tab of [page, reviewer]) tab.on("pageerror", error => issues.push(error.message));
  let verifiedProject = false;
  async function api(name, input, write = false) {
    const url = `${base}/api/trpc/${name}`;
    const reply = write
      ? await context.request.post(url, { data: { json: input }, headers: { origin: base } })
      : await context.request.get(url, { params: { input: JSON.stringify({ json: input }) } });
    return readReply(await reply.json(), name, reply.status());
  }
  async function openScenario(workflowId) {
    const url = `${base}/#/flows/workflow/${workflowId}/editor`;
    if (page.url() === url) await page.reload();
    else await page.goto(url);
    await expect(page.getByRole("button", { name: "更多操作", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "更多操作", exact: true }).click();
    await page.getByRole("menuitem", { name: "业务场景试跑" }).click();
    const dialog = page.getByRole("dialog", { name: "业务场景试跑" });
    await expect(dialog.getByLabel("场景名称")).toBeVisible();
    return dialog;
  }
  const caseName = "误报结案回执核验";
  const title = "报警回执浏览器验收";
  async function trial(dialog, workflow, scenario, actual, passed) {
    await dialog.getByRole("region", { name: "已保存场景" }).getByRole("listitem").filter({ hasText: caseName })
      .getByRole("button", { name: "发起试跑" }).click();
    const report = dialog.getByRole("region", { name: "试跑报告" });
    await expect(report.getByRole("status")).toHaveText(passed ? "已通过" : "未通过");
    await expect(report).toContainText("执行成功");
    const { runs } = await api("workflow.scenarioList", { workflowId: workflow.id });
    const matching = runs.filter(run => run.scenarioId === scenario.id && run.definitionVersion === workflow.definitionVersion);
    assert.equal(matching.length, 1);
    const [attempt] = matching;
    const details = await api("workflow.scenarioReport", { workflowId: workflow.id, scenarioRunId: attempt.id });
    assert.equal(details.runStatus, "success");
    assert.equal(details.status, passed ? "passed" : "failed");
    const receipt = details.assertions.find(item => item.assertion.kind === "outputEquals");
    assert.deepEqual([receipt?.actual, receipt?.passed], [actual, passed]);
    await expect(report.getByRole("link", { name: "打开试跑实例" })).toHaveAttribute("href", new RegExp(attempt.runId + "$"));
    return attempt;
  }
  async function verifyBusinessLookup(workflowId, oldRunId) {
    await page.goto(`${base}/#/runs/monitor/${workflowId}`);
    const history = page.getByRole("region", { name: "运行记录" });
    const historyNumber = history.getByRole("searchbox", { name: "按业务编号精确查找" });
    const recorded = history.getByText("业务编号 00123", { exact: true });
    await expect(recorded).toHaveCount(2);
    await historyNumber.fill("123");
    await expect(history.getByText("当前筛选条件下尚无运行记录。")).toBeVisible();
    await historyNumber.fill("00123");
    await expect(recorded).toHaveCount(2);
    await history.locator(`[id="run-history-${oldRunId}"]`).click();
    await expect(page).toHaveURL(new RegExp(`${oldRunId}$`));

    await page.goto(`${base}/#/runs/workbench`);
    await page.getByRole("button", { name: "我发起", exact: true }).click();
    const workbenchNumber = page.getByRole("textbox", { name: "按业务编号精确查找" });
    const matchingRows = page.getByRole("row").filter({ hasText: title });
    await expect(matchingRows).toHaveCount(2);
    await workbenchNumber.fill("123");
    await expect(matchingRows).toHaveCount(0);
    await workbenchNumber.fill("00123");
    await expect(matchingRows).toHaveCount(2);
    await expect(matchingRows.first()).toContainText("00123");
    await expect(matchingRows.last()).toContainText("00123");
  }
  try {
    await api("auth.login", login, true);
    const preview = await api("project.lifecyclePreview", { projectId });
    assert.equal(preview.code, code);
    assert.equal(preview.workflowCount, 0);
    verifiedProject = true;
    const { id } = await api("project.createWorkflow", { projectId, name: title, flowType: "control", definition: definition("误报关闭") }, true);
    const initial = await api("workflow.get", { id });
    const dialog = await openScenario(id);
    await dialog.getByLabel("场景名称").fill(caseName);
    await dialog.getByRole("button", { name: "从流程引用补充输入字段" }).click();
    await expect(dialog.getByLabel("输入字段 1", { exact: true })).toHaveValue("alarmId");
    await dialog.getByLabel("输入值 1", { exact: true }).fill("00123");
    await dialog.getByRole("button", { name: "添加断言", exact: true }).click();
    await dialog.getByLabel("断言类型").last().selectOption("outputEquals");
    await dialog.getByLabel("返回字段路径").fill("resolution");
    await dialog.getByLabel("预期值", { exact: true }).fill("误报关闭");
    await dialog.getByRole("button", { name: "保存场景" }).click();
    await expect(dialog.getByRole("region", { name: "已保存场景" }).getByText(caseName)).toBeVisible();
    const snapshot = await api("workflow.scenarioList", { workflowId: id });
    const scenario = snapshot.scenarios.find(item => item.name === caseName);
    assert.deepEqual(scenario?.input, { alarmId: "00123" });
    const good = await trial(dialog, initial, scenario, "误报关闭", true);
    await dialog.getByRole("button", { name: "关闭对话框" }).click();
    await expect(dialog).toBeHidden();

    await reviewer.goto(`${base}/#/flows/project/${projectId}`);
    await reviewer.getByRole("button", { name: `更多信息与操作：${title}` }).click();
    await reviewer.getByRole("button", { name: "审核通过", exact: true }).click();
    const review = reviewer.getByRole("dialog", { name: "确认审核通过" });
    await expect(review.getByRole("region", { name: "本次审核版本" })).toContainText(`v${initial.definitionVersion}`);

    await api("workflow.update", { id, expectedDefinitionVersion: initial.definitionVersion, definition: definition("已关闭") }, true);
    const changed = await api("workflow.get", { id });
    assert.equal(changed.definitionVersion, initial.definitionVersion + 1);
    const changedDialog = await openScenario(id);
    await expect(changedDialog).toContainText(`当前保存的候选版本 v${changed.definitionVersion}`);
    const bad = await trial(changedDialog, changed, scenario, "已关闭", false);
    await expect(changedDialog.getByText('失败 · 返回字段 resolution = "误报关闭"')).toBeVisible();
    await addNewerReceipts({ projectId, workflowId: id, attemptId: bad.id, definitionVersion: changed.definitionVersion }, 51);
    const newest = await api("workflow.scenarioList", { workflowId: id });
    assert.equal(newest.runs.length, 50);
    assert.ok(newest.runs.every(run => run.definitionVersion === changed.definitionVersion));

    await review.getByRole("button", { name: "查看试跑证据" }).click();
    const evidence = review.getByRole("region", { name: "业务场景试跑证据" });
    await expect(evidence).toContainText(`v${initial.definitionVersion} 业务场景试跑证据`);
    const historical = evidence.getByRole("region", { name: "试跑报告" });
    await expect(historical.getByRole("status")).toHaveText("已通过");
    await expect(historical).toContainText('实际值 "误报关闭"');
    await expect(historical.getByRole("link", { name: "打开试跑实例" })).toHaveAttribute("href", new RegExp(good.runId + "$"));
    await changedDialog.getByRole("button", { name: "关闭对话框" }).click();
    await expect(changedDialog).toBeHidden();
    await verifyBusinessLookup(id, good.runId);
    assert.deepEqual(issues, []);
    console.log(`场景浏览器验收通过 ${code}。正确回执 ${good.runId}，错误回执 ${bad.runId}，旧版审核证据仍可读取，两个入口均按业务编号精确查询。`);
  } catch (error) {
    console.error("场景验收页面", page.url(), (await page.locator("body").innerText().catch(() => "")).slice(0, 1200));
    if (issues.length) console.error("浏览器运行错误", issues);
    throw error;
  } finally {
    try {
      if (verifiedProject) {
        const preview = await api("project.lifecyclePreview", { projectId });
        assert.equal(preview.code, code);
        await api("project.changeStatus", { projectId, status: "archived", expectedVersion: preview.lifecycleVersion,
          expectedWorkflowCount: preview.workflowCount }, true);
        assert.equal((await api("project.lifecyclePreview", { projectId })).status, "archived");
      }
    } finally {
      await api("auth.logout", null, true).catch(() => {});
      await browser.close();
    }
  }
}

const mode = process.argv[2];
assert.ok(process.argv.length === 2 || (process.argv.length === 3 && mode === "--seed"));
(mode === "--seed" ? createProject() : verify()).catch(error => { console.error(error); process.exitCode = 1; });
