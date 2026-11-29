import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { ResourceEditContext } from "../client/src/contexts/ResourceEditContext";
import { ResourcePermissionNotice } from "../client/src/components/ResourcePermissionNotice";
import { ResourceCatalogNotice } from "../client/src/components/ResourceCatalogNotice";
import { ResourceCatalogContext } from "../client/src/contexts/ResourceCatalogContext";

const render = (canEdit: boolean, refreshing = false) =>
  renderToStaticMarkup(
    createElement(
      ResourceEditContext.Provider,
      {
        value: {
          canEdit,
          canRun: false,
          ready: true,
          refreshing,
          refresh: () => {},
        },
      },
      createElement(ResourcePermissionNotice)
    )
  );

it("表单权限不可用时说明保留填写并允许刷新，读取中不重复提交刷新", () => {
  expect(render(false)).toContain('role="alert"');
  expect(render(false)).toContain("填写内容已保留");
  expect(render(false)).toContain("刷新业务权限");
  expect(render(false, true)).toContain('disabled=""');
  expect(render(true)).toBe("");
  expect(
    renderToStaticMarkup(createElement(ResourcePermissionNotice))
  ).toContain("权限暂不可用");
});
