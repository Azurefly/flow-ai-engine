export const workflowBusinessKeyMaxLength = 160;
export const workflowBusinessKeyInputMaxLength = 120;
const businessKeyInputPattern = new RegExp("^[\\p{L}\\p{N}_:-]+$", "u");

export function isWorkflowBusinessKeyInput(value: string) {
  return value.length <= workflowBusinessKeyInputMaxLength &&
    businessKeyInputPattern.test(value);
}

export function readWorkflowBusinessKeyInput(configuredField: unknown) {
  if (configuredField == null) return null;
  if (typeof configuredField === "string") {
    const field = configuredField.trim();
    if (!field) return null;
    if (isWorkflowBusinessKeyInput(field)) return field;
  }
  throw new Error("业务编号输入字段须填写单个字段名，例如 alarmId，最多 120 字符。");
}

export function resolveWorkflowBusinessKey(configuredField: unknown, input: unknown) {
  const field = readWorkflowBusinessKeyInput(configuredField);
  if (!field) return null;
  const value = input && typeof input === "object" && !Array.isArray(input) && Object.hasOwn(input, field)
    ? (input as Record<string, unknown>)[field] : undefined;
  const key = typeof value === "string" ? value.trim() : "";
  if (!key || key.length > workflowBusinessKeyMaxLength || /[\u0000-\u001f\u007f-\u009f]/.test(key)) {
    throw new Error(`启动输入中的「${field}」须为 1 至 160 字符的文本业务编号，不能包含控制字符。`);
  }
  return key;
}
