import React, { useState, type ReactNode } from "react";

type Schema = { name: string; strict?: boolean; schema: { type: string; properties: Record<string, { type: string }>; required?: string[]; additionalProperties?: boolean } };
const types: Record<string, string> = { string: "文本", number: "数字", integer: "整数", boolean: "布尔" };
const control = "min-h-9 min-w-0 rounded border border-border bg-card px-2";
const object = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);

function simple(value: unknown): value is Schema {
  if (!object(value) || typeof value.name !== "string" || !object(value.schema)) return false;
  const schema = value.schema;
  if (schema.type !== "object" || !object(schema.properties) || Object.keys(schema).some(key => !["type", "properties", "required", "additionalProperties"].includes(key))) return false;
  return (schema.required === undefined || Array.isArray(schema.required) && schema.required.every(name => typeof name === "string" && Object.hasOwn(schema.properties as object, name)))
    && Object.values(schema.properties).every(field => object(field) && Object.keys(field).length === 1 && typeof field.type === "string" && Object.hasOwn(types, field.type));
}

export function LlmOutputSchemaEditor({ value, disabled, advanced, onChange }: {
  value: unknown; disabled: boolean; advanced: ReactNode; onChange: (value: unknown) => void;
}) {
  const [error, setError] = useState("");
  if (value == null || value === "") return <button type="button" disabled={disabled} className={control}
    onClick={() => onChange({ name: "result", schema: { type: "object", properties: { result: { type: "string" } }, required: ["result"], additionalProperties: false } })}>设置结构化输出字段</button>;
  const remove = <button type="button" disabled={disabled} onClick={() => onChange(undefined)}>移除结构化输出</button>;
  if (!simple(value)) return <div><p>此输出使用自定义 Schema。</p>{advanced}{remove}</div>;
  const { schema } = value;
  const fields = Object.entries(schema.properties);
  const update = (next: [string, { type: string }][], required = schema.required || []) => {
    setError("");
    onChange({ ...value, schema: { ...schema, properties: Object.fromEntries(next), required } });
  };
  return <fieldset disabled={disabled} className="grid gap-2">
    <legend>结构化输出字段</legend>
    <label>输出名称 <input className={control} value={value.name} onChange={event => onChange({ ...value, name: event.target.value })} /></label>
    {fields.map(([name, spec], index) => <div className="grid grid-cols-[minmax(0,1fr)_auto_auto_auto] items-center gap-1" key={name}>
      <input aria-label={`字段 ${index + 1} 名称`} className={control} defaultValue={name} onBlur={event => {
        const renamed = event.currentTarget.value.trim();
        if (renamed === name) return;
        if (!renamed || Object.hasOwn(schema.properties, renamed)) {
          event.currentTarget.value = name;
          setError("字段名称不能为空或重复。");
          return;
        }
        update(fields.map(([key, field]) => [key === name ? renamed : key, field]), (schema.required || []).map(key => key === name ? renamed : key));
      }} />
      <select aria-label={`${name} 类型`} className={control} value={spec.type} onChange={event => update(fields.map(([key, field]) => [key, key === name ? { type: event.target.value } : field]))}>
        {Object.entries(types).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select>
      <label><input type="checkbox" disabled={value.strict} checked={schema.required?.includes(name) ?? false} onChange={event => update(fields, event.target.checked
        ? [...schema.required || [], name] : (schema.required || []).filter(key => key !== name))} />必填</label>
      <button type="button" aria-label={`删除字段 ${name}`} onClick={() => update(fields.filter(([key]) => key !== name), (schema.required || []).filter(key => key !== name))}>删除</button>
    </div>)}
    {error && <p role="alert">{error}</p>}
    <button type="button" className={control} onClick={() => {
      let i = fields.length + 1;
      while (Object.hasOwn(schema.properties, "field" + i)) i++;
      const name = "field" + i;
      update([...fields, [name, { type: "string" }]], value.strict ? [...schema.required || [], name] : schema.required);
    }}>添加输出字段</button>
    <details><summary>高级 Schema 配置</summary>{advanced}</details>
    {remove}
  </fieldset>;
}
