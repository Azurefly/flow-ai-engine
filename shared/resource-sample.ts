import { readRunInputRows, type RunInputKind } from "./run-input-editor";

/** Parse sample fields using their declared schema, preserving textual identifiers. */
export function readResourceSample(
  schema: Array<{ name: string; type: string }>,
  rows: Array<{ key: string; value: string }>,
  additionalJson = ""
) {
  const types = new Map(
    schema.map(field => [field.name.trim(), field.type.trim().toLowerCase()])
  );
  const parsed = readRunInputRows(
    rows.map(row => {
      const type = types.get(row.key.trim());
      const kind: RunInputKind =
        type === "number" || type === "integer"
          ? "number"
          : type === "boolean"
            ? "boolean"
            : ["json", "object", "array"].includes(type ?? "")
              ? "json"
              : "text";
      return { ...row, kind };
    })
  );
  for (const [key, value] of Object.entries(parsed.input)) {
    const type = types.get(key);
    if (type === "integer" && !Number.isInteger(value))
      parsed.errors.push(`字段 ${key}：请填写整数。`);
    if (type === "array" && !Array.isArray(value))
      parsed.errors.push(`字段 ${key}：请填写 JSON 数组。`);
    if (
      type === "object" &&
      (!value || typeof value !== "object" || Array.isArray(value))
    )
      parsed.errors.push(`字段 ${key}：请填写 JSON 对象。`);
  }
  if (parsed.errors.length) throw new Error(parsed.errors.join("\n"));
  const sample = Object.keys(parsed.input).length ? [parsed.input] : [];
  if (!additionalJson.trim()) return sample;
  let extra: unknown;
  try {
    extra = JSON.parse(additionalJson);
  } catch {
    throw new Error("多行样本需要有效的 JSON 数组。");
  }
  if (!Array.isArray(extra) || extra.length + sample.length > 200)
    throw new Error("请提供对象数组，样本总数最多 200 行。");
  for (let index = 0; index < extra.length; index++) {
    const row = extra[index];
    if (!row || typeof row !== "object" || Array.isArray(row)) throw new Error(`多行样本第 ${index + 1} 行应为对象。`);
    for (const [key, value] of Object.entries(row)) {
      const type = types.get(key);
      if (value == null || !type) continue;
      if ((type === "integer" && !Number.isSafeInteger(value)) ||
          (type === "number" && (typeof value !== "number" || !Number.isFinite(value))) ||
          (type === "boolean" && typeof value !== "boolean") ||
          (type === "string" && typeof value !== "string") ||
          (type === "array" && !Array.isArray(value)) ||
          (type === "object" && (typeof value !== "object" || Array.isArray(value))))
        throw new Error(`多行样本第 ${index + 1} 行的字段 ${key} 应为 ${type}。`);
    }
    sample.push(row);
  }
  return sample;
}
