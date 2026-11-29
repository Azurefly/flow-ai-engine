import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { canPublishWorkflowVersion, matchesWorkflowDefinitionSnapshot } from "../shared/workflow-publish";

const source = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8").replace(/\s+/g, " ");
const styleSource = source("../client/src/index.css");

it("草稿仍可发布，已发布流程只有存在未发布修改时才能创建新版本", () => {
    expect(canPublishWorkflowVersion("draft", false)).toBe(true);
    expect(canPublishWorkflowVersion("published", false)).toBe(false);
    expect(canPublishWorkflowVersion("published", true)).toBe(true);
  });

it("已发布定义的快照比较忽略JSON键顺序，但识别真实字段变化", () => {
    const persisted = JSON.stringify({
      schemaVersion: 1,
      nodes: [{ id: "state", config: { field: "value", enabled: true } }],
    });

    expect(
      matchesWorkflowDefinitionSnapshot(persisted, {
        nodes: [{ id: "state", config: { enabled: true, field: "value" } }],
        schemaVersion: 1,
      })
    ).toBe(true);
    expect(
      matchesWorkflowDefinitionSnapshot(persisted, {
        schemaVersion: 1,
        nodes: [{ id: "state", config: { field: "changed", enabled: true } }],
      })
    ).toBe(false);
  });

it("普通编辑器高度和滚动规则不覆盖原生全屏布局", () => {
  expect(styleSource).toContain(
    '[data-workflow-editor][data-editor-viewport="true"]:not(:fullscreen) {'
  );
  expect(styleSource).toContain(
    '[data-workflow-editor][data-editor-viewport="true"]:not(:fullscreen) [data-workflow-inspector] {'
  );
  expect(styleSource).toContain(
    '[data-workflow-editor][data-editor-viewport="true"]:not(:fullscreen) [data-workflow-inspector-content] {'
  );
});

it("桌面画布缩放横排且提示避开控件，权限分类使用整行导航", () => {
  const canvasStyles = source("../client/src/components/workflow-canvas-design.css");
  const identityStyles = source("../client/src/components/identity-workbench.css");
  expect(canvasStyles).toContain('.react-flow__controls { display:flex; flex-direction:row;');
  expect(canvasStyles).toContain('[data-workflow-neighborhood] { bottom:64px;');
  expect(identityStyles).toContain('[data-aiflow-identity-page] > .aiflow-split-layout');
  expect(identityStyles).toContain('grid-template-columns:minmax(0,1fr);');
    expect(source("../client/src/selection-states.css")).toContain("background: var(--selection-surface)");
});
