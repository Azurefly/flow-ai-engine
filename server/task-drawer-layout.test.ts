import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const css = readFileSync(
  new URL("../client/src/components/task-drawer.css", import.meta.url),
  "utf8"
);

it("标题和提交栏不随表单滚动，窄屏表单保持单列", () => {
  expect(css).toContain("height: 100dvh");
  expect(css).toMatch(
    /\.task-body\s*\{[^}]*min-height: 0;[^}]*overflow-y: auto/s
  );
  expect(css).toMatch(
    /\.task-header,\s*\.task-actions\s*\{[^}]*flex-shrink: 0/s
  );
  expect(css).toContain("grid-template-columns: minmax(0, 1fr)");
  expect(css).toContain("env(safe-area-inset-bottom)");
});
