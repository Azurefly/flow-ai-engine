import { describe, expect, it } from "vitest";
import { canConnectCanvasNodes } from "../client/src/components/workflow-canvas-connections";
import type { FlowNodeType } from "../shared/workflow-node-contract";
const node = (id: string, kind: FlowNodeType) => ({
  id,
  data: { kind, config: {} },
});

describe("画布多分支连线", () => {
  it.each(["http", "llm"] as const)("%s 可以直接连接 REST 和方法节点", sourceKind => {
    for (const targetKind of ["rest", "method"] as const)
      expect(canConnectCanvasNodes(node("source", sourceKind), node("target", targetKind), [], "control")).toBe(true);
  });
  it("控制流程可创建受上限保护的同节点返回线，数据流程保持无环", () => {
    const router = node("route", "router");
    expect(canConnectCanvasNodes(router, router, [], "control")).toBe(true);
    expect(canConnectCanvasNodes(router, router, [], "data")).toBe(false);
    const review = node("review", "operate");
    expect(canConnectCanvasNodes(review, review, [], "control")).toBe(false);
    const retry = { id: "review", data: { kind: "operate" as const, config: {
      outcomeMode: "explicit", outcomes: [{ code: "retry" }, { code: "approved" }],
    } } };
    expect(canConnectCanvasNodes(retry, retry, [], "control")).toBe(true);
    const rest = node("request", "rest");
    expect(canConnectCanvasNodes(rest, rest, [], "control")).toBe(false);
    expect(canConnectCanvasNodes(review, review, [], "state")).toBe(false);
  });
  it("数据开始节点可连接多路资源，控制流程保留单出口限制", () => {
    const edges = [{ source: "start", target: "left" }];
    expect(
      canConnectCanvasNodes(
        node("start", "start"),
        node("right", "source"),
        edges,
        "data"
      )
    ).toBe(true);
    expect(
      canConnectCanvasNodes(
        node("start", "start"),
        node("right", "http"),
        edges,
        "control"
      )
    ).toBe(false);
  });
  it("允许结束节点接收不同分支，也允许条件另一分支直接结束", () => {
    const edges = [
      { source: "condition", sourceHandle: "true", target: "work" },
      { source: "other", target: "end" },
    ];
    expect(
      canConnectCanvasNodes(
        node("condition", "condition"),
        node("end", "end"),
        edges,
        "control"
      )
    ).toBe(true);
  });
  it("继续阻止重复连线、自环和倒接开始结束节点", () => {
    const start = node("start", "start");
    const source = node("source", "source");
    expect(
      canConnectCanvasNodes(
        start,
        source,
        [{ source: "start", target: "source" }],
        "data"
      )
    ).toBe(false);
    expect(canConnectCanvasNodes(source, source, [], "data")).toBe(false);
    expect(canConnectCanvasNodes(source, start, [], "data")).toBe(false);
    expect(canConnectCanvasNodes(node("end", "end"), source, [], "data")).toBe(
      false
    );
  });
});
