import { describe, expect, it } from "vitest";
import { loginRateLimitKey, nextFailureWindow } from "./_core/login-rate-limit";

describe("登录失败窗口", () => {
  it("锁定期间并发返回的失败维持原截止时间，过期后重新计数", () => {
    const first = { failures: 4, firstFailureAt: 1000, lockedUntil: 0, lockLevel: 0 };
    const locked = nextFailureWindow(first, 2000);
    expect(locked.lockedUntil).toBe(32000);
    expect(nextFailureWindow(locked, 31000)).toEqual(locked);
    expect(nextFailureWindow({ ...locked, failures: 4 }, 32001).lockedUntil).toBe(92001);
    expect(nextFailureWindow(locked, 1_000_000)).toEqual({
      failures: 1, firstFailureAt: 1_000_000, lockedUntil: 0, lockLevel: 0,
    });
  });
  it("各副本使用相同的账号和来源标识", () => {
    expect(loginRateLimitKey(" Admin ", "LOCAL")).toBe(loginRateLimitKey("admin", "local"));
    expect(loginRateLimitKey("Admin", "local")).not.toBe(loginRateLimitKey("Admin", "another"));
  });
});
