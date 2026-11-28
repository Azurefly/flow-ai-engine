import { expect, it } from "vitest";
import { compileDerivedValue } from "./dataflow-derive";
import { dataflowFilter } from "./dataflow-filter";

it("支持首个条件及多条件组合，并沿用原有文本比较", () => {
  const rows = [
    { state: "valid", amount: 2 },
    { state: "valid", amount: 12 },
    { state: "pending", amount: 20 },
  ];
  const conditions = {
    filterField: "state",
    filterValue: "valid",
    additionalConditions: [
      { field: "amount", operator: "greaterThan", value: 10 },
    ],
  };
  expect(rows.filter(dataflowFilter(conditions))).toEqual([rows[1]]);
  expect(rows.filter(dataflowFilter({ ...conditions, match: "any" }))).toEqual(
    rows
  );
  expect(
    rows.filter(dataflowFilter({ filterField: "amount", filterValue: "12" }))
  ).toEqual([rows[1]]);
  expect(() =>
    dataflowFilter({ ...conditions, additionalConditions: [{}] })
  ).toThrow("筛选字段");
});
it("计算两列的金额或文字，保留空值和存量表达式的字面语义", () => {
  const formula = (operation: string) =>
    compileDerivedValue({
      formula: { operation, leftField: "a", rightField: "b" },
    });
  expect(formula("multiply")({ a: 6, b: 4 })).toBe(24);
  expect(formula("concat")({ a: "A", b: "01" })).toBe("A01");
  expect(formula("add")({ a: null, b: 8 })).toBe(null);
  expect(() => formula("divide")({ a: 4, b: 0 })).toThrow("除数为零");
  expect(() => formula("add")({ a: 2 })).toThrow("缺少输入");
  expect(() => formula("other")).toThrow("派生公式");
  expect(compileDerivedValue({ expression: "price * qty" })({})).toBe(
    "price * qty"
  );
  expect(compileDerivedValue({ expression: "{{code}}" })({ code: "001" })).toBe(
    "001"
  );
});
