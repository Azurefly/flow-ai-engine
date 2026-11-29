const assert = require("node:assert/strict");

// Compare the actual content boxes to the usable viewport, including any scrollbar.
async function measureWorkspaces(page, base, projectId, widths = [390, 1280, 1920, 2560]) {
  const routes = [
    ["业务中心", "#/flows", "[data-aiflow-business-center] > .aiflow-page-content"],
    ["项目", "#/flows/project/" + projectId, "[data-aiflow-project-workspace] > section"],
    ["已启动流程", "#/runs/workbench", "[data-workbench-layout]"],
    ["流程仓库", "#/warehouse", "[data-aiflow-warehouse] > .aiflow-page-content"],
    ["用户与权限", "#/system/identity", "[data-aiflow-identity-page] > .aiflow-page-content"],
    ["系统配置", "#/system/config", "[data-aiflow-system-config] > .aiflow-page-content"],
  ];
  const measurements = [];
  for (const [name, route, selector] of routes) {
    await page.goto(base + "/" + route);
    const content = page.locator(selector).first();
    await content.waitFor({ state: "visible", timeout: 30000 });
    for (const width of widths) {
      await page.setViewportSize({ width, height: width <= 390 ? 844 : 960 });
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
      const bounds = await content.evaluate(el => {
        const rect = el.getBoundingClientRect(), html = document.documentElement;
        return { left: Math.round(rect.left), right: Math.round(html.clientWidth - rect.right), content: Math.round(rect.width),
          overflow: html.scrollWidth - html.clientWidth };
      });
      measurements.push({ name, width, ...bounds });
    }
  }
  return measurements;
}

function assertWorkspaceWidths(measurements) {
  for (const row of measurements) {
    assert.ok(row.overflow <= 1 && row.left >= -1 && row.right >= -1, JSON.stringify(row));
    const gutter = row.width < 768 ? 24 : 40;
    assert.ok(row.left <= gutter && row.right <= gutter, JSON.stringify(row));
  }
}
module.exports = { measureWorkspaces, assertWorkspaceWidths };
