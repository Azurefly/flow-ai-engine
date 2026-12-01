import { useId, type ComponentPropsWithoutRef } from "react";

export function DataflowColumnInput({
  suggestions,
  ...inputProps
}: Omit<ComponentPropsWithoutRef<"input">, "list"> & {
  suggestions?: readonly string[];
}) {
  const listId = useId();
  return (
    <>
      <input {...inputProps} list={suggestions?.length ? listId : undefined} />
      {suggestions?.length ? (
        <datalist id={listId}>
          {suggestions.map(name => <option key={name} value={name} />)}
        </datalist>
      ) : null}
    </>
  );
}
