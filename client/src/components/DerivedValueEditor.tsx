import { deriveOperations } from "@shared/dataflow-derive";
import { NodeValueEditor } from "./NodeValueEditor";

export function DerivedValueEditor({
  record,
  disabled,
  onChange,
}: {
  record: Record<string, unknown>;
  disabled: boolean;
  onChange: (next: Record<string, unknown>) => void;
}) {
  const formula = record.formula as Record<string, string> | undefined;
  const inputClass = "h-9 w-full rounded border border-border bg-card px-2";
  return (
    <div className="grid gap-2">
      <label>
        取值方式
        <select
          className={inputClass}
          disabled={disabled}
          value={formula ? "formula" : "value"}
          onChange={event => {
            const { formula: previous, ...base } = record;
            onChange(
              event.target.value === "value"
                ? base
                : {
                    ...base,
                    formula: {
                      leftField: "",
                      rightField: "",
                      operation: "multiply",
                    },
                  }
            );
          }}
        >
          <option value="value">固定值或字段引用</option>
          <option value="formula">两列计算</option>
        </select>
      </label>
      {formula ? (
        <>
          <label>
            左侧字段
            <input
              className={inputClass}
              disabled={disabled}
              value={formula.leftField ?? ""}
              onChange={e =>
                onChange({
                  ...record,
                  formula: { ...formula, leftField: e.target.value },
                })
              }
            />
          </label>
          <label>
            运算
            <select
              className={inputClass}
              disabled={disabled}
              value={formula.operation}
              onChange={e =>
                onChange({
                  ...record,
                  formula: { ...formula, operation: e.target.value },
                })
              }
            >
              {deriveOperations.map(op => (
                <option key={op.value} value={op.value}>
                  {op.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            右侧字段
            <input
              className={inputClass}
              disabled={disabled}
              value={formula.rightField ?? ""}
              onChange={e =>
                onChange({
                  ...record,
                  formula: { ...formula, rightField: e.target.value },
                })
              }
            />
          </label>
        </>
      ) : (
        <NodeValueEditor
          value={String(record.expression ?? "")}
          disabled={disabled}
          textOnly
          singleField
          label="派生字段取值"
          onChange={value => onChange({ ...record, expression: String(value) })}
        />
      )}
    </div>
  );
}
