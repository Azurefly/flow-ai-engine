export const maxDataflowReadRows = 10_000;

export function dataflowReadLimit(value: unknown, fallback: number) {
  if (value === undefined || value === null || value === "") return fallback;
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 1 ||
    value > maxDataflowReadRows
  )
    throw new Error(`读取行数必须为 1 至 ${maxDataflowReadRows} 的整数。`);
  return value;
}
