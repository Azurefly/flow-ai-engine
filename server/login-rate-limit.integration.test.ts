import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { checkLoginRateLimit, clearLoginFailures, loginRateLimitKey, recordLoginFailure } from "./_core/login-rate-limit";

it("独立数据库连接共享失败计数、重试时间和成功登录后的清除", async () => {
  const key = loginRateLimitKey(randomUUID(), "report-lab");
  const at = Date.now();
  try {
    const first = await Promise.all(Array.from({ length: 5 }, () => recordLoginFailure(key, at)));
    expect(first.filter(result => result.allowed)).toHaveLength(4);
    expect(await checkLoginRateLimit(key, at + 2000)).toEqual({ allowed: false, retryAfterSeconds: 28 });
    expect(await checkLoginRateLimit(key, at + 30000)).toEqual({ allowed: true });
    for (let i = 0; i < 5; i++) await recordLoginFailure(key, at + 30001);
    expect(await checkLoginRateLimit(key, at + 30001)).toEqual({ allowed: false, retryAfterSeconds: 60 });
    await clearLoginFailures(key);
    expect(await checkLoginRateLimit(key, at + 30001)).toEqual({ allowed: true });
  } finally {
    await clearLoginFailures(key);
  }
});
