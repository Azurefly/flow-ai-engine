import { describe, expect, it } from "vitest";
import { resolveWorkflowBusinessKey } from "./workflow-business-key";
import { validateNodeConfig } from "./workflow-node-contract";

describe("流程实例业务编号", () => {
  it("按配置保留文本编号并兼容未配置的旧流程", () => {
    expect(resolveWorkflowBusinessKey("  报警编号 ", { 报警编号: " 00123 " })).toBe("00123");
    expect(resolveWorkflowBusinessKey(undefined, { alarmId: "00123" })).toBeNull();
    expect(resolveWorkflowBusinessKey("", {})).toBeNull();
  });

  it("拒绝无效启动字段、缺失值与隐式类型转换", () => {
    expect(() => validateNodeConfig("start", { initialVariables: {}, businessKeyInput: "{{input.alarmId}}" }))
      .toThrow(/单个字段名/);
    for (const input of [{}, { alarmId: 123 }, { alarmId: " " }, { alarmId: "1\n23" },
      { alarmId: "a".repeat(161) }, Object.create({ alarmId: "00123" })]) {
      expect(() => resolveWorkflowBusinessKey("alarmId", input)).toThrow(/文本业务编号/);
    }
  });
});
