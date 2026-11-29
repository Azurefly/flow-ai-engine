import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
const router = readFileSync(new URL("./routers.ts", import.meta.url), "utf8");
it("登录与当前账号均使用白名单投影", () => {
  expect(router).toContain("return publicAuthAccount(ctx.user)");
  expect(router).toContain("return publicAuthAccount(result.user)");
});
