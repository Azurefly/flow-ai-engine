import { expect, it } from "vitest";
import { readResourceSample } from "./resource-sample";

const schema = [
  { name: "id", type: "string" },
  { name: "amount", type: "number" },
  { name: "active", type: "boolean" },
];

it("preserves textual identifiers and creates typed sample values", () => {
  expect(
    readResourceSample(schema, [
      { key: "id", value: "00101" },
      { key: "amount", value: "250.5" },
      { key: "active", value: "false" },
    ])
  ).toEqual([{ id: "00101", amount: 250.5, active: false }]);
});

it.each(["", "abc", "9007199254740993"])(
  "rejects invalid numeric sample %s",
  value => {
    expect(() =>
      readResourceSample(schema, [{ key: "amount", value }])
    ).toThrow();
  }
);

it("rejects invalid booleans and duplicate fields", () => {
  expect(() =>
    readResourceSample(schema, [{ key: "active", value: "yes" }])
  ).toThrow();
  expect(() =>
    readResourceSample(schema, [
      { key: "id", value: "a" },
      { key: "id", value: "b" },
    ])
  ).toThrow();
});

it("validates structured sample values and empty samples", () => {
  expect(readResourceSample([], [])).toEqual([]);
  expect(
    readResourceSample(
      [{ name: "items", type: "array" }],
      [{ key: "items", value: "[1,false]" }]
    )
  ).toEqual([{ items: [1, false] }]);
  expect(() =>
    readResourceSample(
      [{ name: "items", type: "array" }],
      [{ key: "items", value: "{}" }]
    )
  ).toThrow();
});

it("合并首行与 JSON 样本，保留类型并检查每一行和总行数", () => {
  expect(readResourceSample(schema, [{ key: "id", value: "001" }], '[{"id":"002","amount":0,"active":false},{"id":"003","amount":null}]'))
    .toEqual([{ id: "001" }, { id: "002", amount: 0, active: false }, { id: "003", amount: null }]);
  expect(() => readResourceSample(schema, [], '[{},{"active":"false"}]')).toThrow("第 2 行");
  expect(() => readResourceSample(schema, [], '{"id":"002"}')).toThrow("对象数组");
  expect(() => readResourceSample(schema, [], "[false]")).toThrow("第 1 行");
  expect(() => readResourceSample(schema, [{ key: "id", value: "1" }], JSON.stringify(Array(200).fill({})))).toThrow("200");
});
