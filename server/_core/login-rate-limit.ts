import { createHash } from "node:crypto";
import type { RowDataPacket } from "mysql2";
import { getSharedPool } from "../db";

type FailureWindow = {
  failures: number;
  firstFailureAt: number;
  lockedUntil: number;
  lockLevel: number;
};

const WINDOW_MS = 15 * 60 * 1000;
const BASE_LOCK_MS = 30 * 1000;
const MAX_FAILURES = 5;

export function loginRateLimitKey(username: string, ip: string) {
  const normalized = [username, ip || "unknown"].map(value => value.trim().toLowerCase().slice(0, 160));
  return createHash("sha256").update(JSON.stringify(normalized)).digest("hex");
}

function decision(lockedUntil: number, at: number) {
  return lockedUntil > at
    ? { allowed: false as const, retryAfterSeconds: Math.ceil((lockedUntil - at) / 1000) }
    : { allowed: true as const };
}

export function nextFailureWindow(previous: FailureWindow, at: number): FailureWindow {
  if (previous.lockedUntil > at) return previous;
  const window = at - previous.firstFailureAt > WINDOW_MS
    ? { failures: 0, firstFailureAt: at, lockedUntil: 0, lockLevel: 0 }
    : previous;
  const failures = window.failures + 1;
  if (failures < MAX_FAILURES) return { ...window, failures };
  const lockLevel = Math.min(window.lockLevel + 1, 6);
  const lockedUntil = at + Math.min(BASE_LOCK_MS * 2 ** (lockLevel - 1), WINDOW_MS);
  return { failures: 0, firstFailureAt: at, lockLevel, lockedUntil };
}

export async function checkLoginRateLimit(key: string, at = Date.now()) {
  const [rows] = await getSharedPool().execute<RowDataPacket[]>(
    "SELECT lockedUntil FROM login_failure_window WHERE keyHash=?", [key]
  );
  return decision(Number(rows[0]?.lockedUntil ?? 0), at);
}

export async function recordLoginFailure(key: string, at = Date.now()) {
  const connection = await getSharedPool().getConnection();
  try {
    // Run expiry maintenance outside the per-account transaction to keep its lock set small.
    await connection.query("DELETE FROM login_failure_window WHERE expiresAt < ? ORDER BY expiresAt LIMIT 16", [at]);
    await connection.beginTransaction();
    await connection.execute(
      "INSERT INTO login_failure_window (keyHash,firstFailureAt,expiresAt) VALUES (?,?,?) ON DUPLICATE KEY UPDATE keyHash=VALUES(keyHash)",
      [key, at, at + WINDOW_MS]
    );
    const [rows] = await connection.execute<(RowDataPacket & FailureWindow)[]>(
      "SELECT failures,firstFailureAt,lockedUntil,lockLevel FROM login_failure_window WHERE keyHash=? FOR UPDATE", [key]
    );
    const next = nextFailureWindow(rows[0], at);
    await connection.execute(
      "UPDATE login_failure_window SET failures=?,firstFailureAt=?,lockedUntil=?,lockLevel=?,expiresAt=? WHERE keyHash=?",
      [next.failures, next.firstFailureAt, next.lockedUntil, next.lockLevel, Math.max(next.firstFailureAt + WINDOW_MS, next.lockedUntil), key]
    );
    await connection.commit();
    return decision(next.lockedUntil, at);
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

export async function clearLoginFailures(key: string) {
  await getSharedPool().execute("DELETE FROM login_failure_window WHERE keyHash=?", [key]);
}
