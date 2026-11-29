const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { chromium, expect: playwrightExpect } = require("../tests/automation/e2e/node_modules/@playwright/test");
const expect = playwrightExpect.configure({ timeout: 45000 });
const { acceptanceLogin } = require("./acceptance-target.cjs");
const { measureWorkspaces, assertWorkspaceWidths } = require("./workspace-layout-checks.cjs");
const { getFlowProfile } = require("../shared/flow-profile-contract.ts");
const { FLOW_NODE_DEFINITIONS, createDefaultNodeConfig } = require("../shared/workflow-node-contract.ts");

async function main() {
  const { base, username, password } = acceptanceLogin(process.env);
  const browser = await chromium.launch({ channel: process.env.FLOW_BROWSER_CHANNEL || undefined });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "zh-CN" });
  const page = await context.newPage();
  const issues = [];
  page.on("pageerror", error => issues.push(error.message));
  const code = "EDITOR" + randomUUID().replaceAll("-", "").slice(0, 10).toUpperCase();
  let projectId;
  const heights = {};
  const types = new Set();
  let widths;
  const selection = page.getByLabel("定位并配置节点", { exact: true });
  const pane = page.locator("[data-flow-canvas-viewport]:visible").first();
  async function api(method, name, input) {
    const url = base + "/api/trpc/" + name;
    const reply = method === "GET"
      ? await context.request.get(url, { params: { input: JSON.stringify({ json: input }) } })
      : await context.request.post(url, { data: { json: input }, headers: { origin: base } });
    if (!reply.ok()) throw new Error(name + " HTTP " + reply.status());
    return (await reply.json()).result.data.json;
  }
  async function create(name, flowType, kinds, edges = []) {
    const nodes = kinds.map((type, i) => ({ id: type, type, name: "验收 · " + FLOW_NODE_DEFINITIONS[type].label,
      position: { x: (i % 4) * 340, y: Math.floor(i / 4) * 185 }, config: createDefaultNodeConfig(type) }));
    return (await api("POST", "project.createWorkflow", { projectId, name, flowType,
      definition: { schemaVersion: 1, viewport: { x: 0, y: 0, zoom: 1 }, settings: {}, nodes, edges } })).id;
  }
  async function measure(state) {
    await expect(pane).toBeVisible();
    const visibleHeight = () => pane.evaluate(el => {
      const bounds = el.getBoundingClientRect();
      let top = Math.max(0, bounds.top), bottom = Math.min(innerHeight, bounds.bottom);
      for (let parent = el.parentElement; parent; parent = parent.parentElement) {
        if (["auto", "hidden", "scroll", "clip"].includes(getComputedStyle(parent).overflowY)) {
          const box = parent.getBoundingClientRect();
          top = Math.max(top, box.top); bottom = Math.min(bottom, box.bottom);
        }
      }
      return Math.round(bottom - top);
    });
    await expect.poll(visibleHeight).toBeGreaterThanOrEqual(520);
    heights[state] = await visibleHeight();
  }
  try {
    await api("POST", "auth.login", { username, password });
    ({ id: projectId } = await api("POST", "project.create", { code, name: "评估报告 · 画布回归 " + code }));
    const fixture = await create("预检与紧凑画布", "data", ["start", "source", "end"], [
      { id: "first-edge", sourceNodeId: "start", targetNodeId: "source" },
      { id: "last-edge", sourceNodeId: "source", targetNodeId: "end" },
    ]);
    await page.goto(base + "/#/flows/workflow/" + fixture + "/editor");
    await measure("editor");
    const dark = page.getByRole("button", { name: "切换至暗黑模式" });
    if (await dark.count()) await dark.click();
    await expect(page.locator("html")).toHaveClass(/dark/);
    const map = pane.locator(".react-flow__minimap");
    await expect(map).toBeVisible();
    const mapColor = await map.evaluate(el => getComputedStyle(el).backgroundColor);
    assert.ok(mapColor !== "rgb(255, 255, 255)" && mapColor !== "rgba(0, 0, 0, 0)", "暗色小地图需要可辨识的背景");
    const selectStyle = await selection.evaluate(el => ({
      appearance: getComputedStyle(el).appearance, arrow: getComputedStyle(el).backgroundImage,
      inlineArrows: Array.from(el.parentElement.children).filter(other => other.tagName.toLowerCase() === "svg").length,
    }));
    assert.equal(selectStyle.appearance, "none");
    assert.ok(selectStyle.arrow !== "none");
    assert.equal(selectStyle.inlineArrows, 0);
    await page.locator("[data-editor-more]").click();
    await page.getByRole("menuitem", { name: "预检流程" }).click();
    await expect(page.getByText("流程预检未通过", { exact: true })).toBeVisible();
    await measure("preflightFailed");
    await page.locator(".editor-preflight summary").click();
    await page.getByRole("button", { name: "定位第一项" }).click();
    await expect(selection).toHaveValue("source");
    await page.getByRole("button", { name: "最小化面板" }).click();
    const edge = page.locator(".react-flow__edge").filter({ has: page.locator('path[id="first-edge"]') });
    // Click the rendered curve, including the SVG viewport transformation.
    await expect(async () => {
      const hit = await edge.locator("path.react-flow__edge-path").evaluate(path => {
        for (const fraction of [0.5, 0.33, 0.67, 0.2, 0.8]) {
          const p = path.getPointAtLength(path.getTotalLength() * fraction).matrixTransform(path.getScreenCTM());
          if (document.elementFromPoint(p.x, p.y)?.closest(".react-flow__edge") === path.closest(".react-flow__edge"))
            return { x: p.x, y: p.y };
        }
        return null;
      });
      assert.ok(hit, "连线应有可点击的可见曲线");
      await page.mouse.click(hit.x, hit.y);
      await expect(pane.getByRole("button", { name: "删除连线" })).toBeVisible({ timeout: 800 });
    }).toPass({ timeout: 10000 });
    await expect(page.locator("[data-canvas-redesign]")).toHaveAttribute("data-inspector-mode", "compact");
    await pane.getByRole("button", { name: "删除连线" }).click();
    await expect(edge).toHaveCount(0);
    await page.getByRole("button", { name: "撤销", exact: true }).click();
    await expect(edge).toHaveCount(1);
    await page.getByRole("button", { name: "全屏展示", exact: true }).click();
    await measure("fullscreen");
    await page.getByRole("button", { name: "退出全屏", exact: true }).click();
    await page.goto(base + "/#/flows/workflow/" + fixture + "/detail");
    await expect(page.getByRole("button", { name: "全屏查看" })).toBeVisible();
    await measure("readOnly");
    for (const profile of ["state", "control", "data"]) {
      const kinds = getFlowProfile(profile).allowedNodeTypes;
      const id = await create("节点面板 · " + profile, profile, kinds);
      await page.goto(base + "/#/flows/workflow/" + id + "/editor");
      for (const type of kinds) {
        await selection.selectOption(type);
        const node = page.locator('[data-workflow-inspector-header]');
        await expect(node).toContainText(FLOW_NODE_DEFINITIONS[type].label + "配置");
        const panel = page.locator("[data-node-config-panel]");
        if (type === "operate" && profile === "state") {
          const first = panel.getByRole("tab").first(), last = panel.getByRole("tab").last();
          await first.focus();
          await first.press("End"); await expect(last).toBeFocused();
          await last.press("Home"); await expect(first).toBeFocused();
          await first.press("ArrowRight");
          const assignees = panel.getByRole("tab", { name: "处理人" });
          await expect(assignees).toHaveAttribute("aria-selected", "true");
          await expect(panel.getByText("参与人解析预览", { exact: true })).toBeVisible();
          await assignees.press("ArrowLeft"); await expect(first).toBeFocused();
        }
        if (type === "state") await expect(panel.getByRole("tab", { name: "状态显示" })).toBeVisible();
        if (type === "join") await expect(panel.getByRole("option", { name: "请先连接两个不同的上游节点，再选择左右输入" })).toHaveCount(2);
        types.add(type);
      }
    }
    assert.deepEqual([...types].sort(), Object.keys(FLOW_NODE_DEFINITIONS).sort());
    widths = await measureWorkspaces(page, base, projectId);
    assertWorkspaceWidths(widths);
    assert.deepEqual(issues, []);
  } finally {
    try {
      if (projectId) {
        const preview = await api("GET", "project.lifecyclePreview", { projectId });
        assert.equal(preview.code, code);
        await api("POST", "project.changeStatus", { projectId, status: "archived", expectedVersion: preview.lifecycleVersion, expectedWorkflowCount: preview.workflowCount });
      }
    } finally { await browser.close(); }
  }
  console.log(JSON.stringify({ heights, widths, distinctNodeTypes: types.size, pageErrors: issues.length }));
}

main().catch(error => { console.error(error); process.exitCode = 1; });
