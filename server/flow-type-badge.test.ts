import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FlowTypeBadge } from "../client/src/components/FlowTypeBadge";
import { presentProcessInstance } from "./process-instance-state";

describe("已启动流程类型展示", () => {
  it.each([
    ["state", "状态流程"],
    ["control", "控制流程"],
    ["data", "数据流程"],
    [undefined, "未标注类型"],
    ["legacy", "未知类型（原值：legacy）"],
  ])("明确展示 %s 的实际类型", (type, label) => {
    const run = presentProcessInstance({ flowType: type });
    const html = renderToStaticMarkup(createElement(FlowTypeBadge, { type: run.flowType }));
    expect(html).toContain(label);
    expect(html).toContain(`data-flow-type="${type ?? "unknown"}"`);
  });
});
