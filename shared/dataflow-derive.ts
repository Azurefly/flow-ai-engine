export const deriveOperations = [
  { value: "multiply", label: "乘" },
  { value: "divide", label: "除" },
  { value: "add", label: "加" },
  { value: "subtract", label: "减" },
  { value: "concat", label: "拼接文字" },
];
type Row = Record<string, unknown>;
export function compileDerivedValue(item: Row): (row: Row) => unknown {
  if (item.formula === undefined) {
    const expression = String(item.expression ?? "").trim();
    if (!expression) throw new Error("派生需填写字段名称和表达式。");
    const reference = /^\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}$/.exec(
      expression
    );
    if (reference) return row => row[reference[1]];
    const value = /^-?\d+(?:\.\d+)?$/.test(expression)
      ? Number(expression)
      : /^(true|false)$/i.test(expression)
        ? expression.toLowerCase() === "true"
        : expression;
    return () => value;
  }
  if (
    !item.formula ||
    typeof item.formula !== "object" ||
    Array.isArray(item.formula)
  )
    throw new Error("派生公式格式无效。");
  const { operation, leftField, rightField } = item.formula as Row;
  if (
    !deriveOperations.some(op => op.value === operation) ||
    typeof leftField !== "string" ||
    !leftField.trim() ||
    typeof rightField !== "string" ||
    !rightField.trim()
  )
    throw new Error("派生公式需选择运算并填写左右两个字段。");
  const leftKey = leftField.trim(),
    rightKey = rightField.trim();
  return row => {
    if (!Object.hasOwn(row, leftKey) || !Object.hasOwn(row, rightKey))
      throw new Error(`派生公式缺少输入字段 ${leftKey} 或 ${rightKey}。`);
    const left = row[leftKey],
      right = row[rightKey];
    if (left == null || right == null) return null;
    if (operation === "concat") {
      if (typeof left === "object" || typeof right === "object")
        throw new Error("拼接文字需要标量字段。");
      return String(left) + String(right);
    }
    if (typeof left !== "number" || typeof right !== "number")
      throw new Error("派生算术公式需要数字字段。");
    const result =
      operation === "multiply"
        ? left * right
        : operation === "add"
          ? left + right
          : operation === "subtract"
            ? left - right
            : left / right;
    if (!Number.isFinite(result))
      throw new Error("派生公式结果超出数值范围或除数为零。");
    return result;
  };
}
