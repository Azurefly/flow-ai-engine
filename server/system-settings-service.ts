import { encryptLlmApiKey, type LlmCredentialChange } from "./llm-secret-storage";
import { TRPCError } from "@trpc/server";
import { DEFAULT_SYSTEM_SETTINGS as defaultSettings, assertSystemSettingConfigToken, mergeSystemSettingValue, publicSystemSettingValue, readSystemSettingValue, systemSettingConfigToken } from "./system-setting-config";
import { createHash, randomUUID } from "node:crypto";
import { canonicalResourcePayload, resourceRequestKeyPattern } from "../shared/resource-creation";
import mysql from "mysql2/promise";
import { getSharedPool } from "./db";
import { recordAuthorizationAudit } from "./iam-service";

export type User = { id: number; role: "user" | "admin"; tokenVersion?: number };
export type JsonRecord = Record<string, unknown>;
export const db = () => getSharedPool();
export const parseJson = (value: unknown) => {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
};

export async function getP1SystemSettings(options?: { connection?: mysql.PoolConnection; lock?: boolean }) {
  const [rows] = await (options?.connection ?? db()).query<mysql.RowDataPacket[]>(
    "SELECT * FROM system_setting WHERE `key` IN ('general','approval','llm')" + (options?.lock ? " FOR SHARE" : "")
  );
  const settings: Record<string, unknown> = { ...defaultSettings };
  rows.forEach(row => {
    settings[row.key] = parseJson(row.valueJson);
  });
  const values = settings as typeof defaultSettings;
  return { ...values, llm: publicSystemSettingValue("llm", values.llm) as typeof defaultSettings.llm, configTokens: {
    llm: systemSettingConfigToken("llm", values.llm),
    general: systemSettingConfigToken("general", values.general),
    approval: systemSettingConfigToken("approval", values.approval),
  } };
}

export async function getPublicGeneralSettings() {
  const settings = await getP1SystemSettings();
  return {
    platformName: String(
      settings.general.platformName || "Flow AI Engine"
    ).slice(0, 120),
    watermarkEnabled: Boolean(settings.general.watermarkEnabled),
    watermarkText: String(settings.general.watermarkText || "").slice(0, 120),
  };
}

export async function isProjectApprovalRequired(connection?: mysql.PoolConnection) {
  return Boolean((await getP1SystemSettings(connection ? { connection, lock: true } : undefined)).approval.requireProjectApproval);
}

export async function updateP1SystemSetting(
  user: User,
  key: "general" | "approval" | "llm",
  value: JsonRecord,
  expectedConfigToken?: string,
  llmCredential?: LlmCredentialChange,
  watermarkConfirmationId?: string
) {
  if (llmCredential && key !== "llm") throw new TRPCError({ code: "BAD_REQUEST", message: "仅模型服务可更新 API Key。" });
  if (!expectedConfigToken) assertSystemSettingConfigToken(key, expectedConfigToken, null);
  if (watermarkConfirmationId !== undefined &&
      (!resourceRequestKeyPattern.test(watermarkConfirmationId) || key !== "general" ||
       Object.keys(value).some(field => !["watermarkEnabled", "watermarkText"].includes(field)))) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "水印确认请求无效。" });
  }
  const payloadHash = watermarkConfirmationId
    ? createHash("sha256").update(canonicalResourcePayload({ expectedConfigToken, value })).digest("hex")
    : undefined;
  for (let attempt = 0; attempt < 3; attempt++) {
    const connection = await db().getConnection();
    let retry = false;
    try {
      await connection.beginTransaction();
      const [actors] = await connection.query<mysql.RowDataPacket[]>("SELECT id,role,status,tokenVersion FROM users WHERE id=? FOR UPDATE", [user.id]);
      const actor = actors[0];
      if (!actor || actor.role !== "admin" || actor.status !== "active" || (user.tokenVersion !== undefined && Number(actor.tokenVersion) !== user.tokenVersion)) throw new TRPCError({ code: "FORBIDDEN", message: "当前账号无权维护系统设置，请刷新权限后重试。" });
      const [rows] = await connection.query<mysql.RowDataPacket[]>("SELECT valueJson FROM system_setting WHERE `key`=? FOR UPDATE", [key]);
      const existing = readSystemSettingValue(key, parseJson(rows[0]?.valueJson));
      if (watermarkConfirmationId) {
        // The actor row serializes confirmations with the same actor and proposal ID.
        const [receipts] = await connection.query<mysql.RowDataPacket[]>(
          "SELECT detailsJson->>'$.payloadHash' AS payloadHash FROM authorization_audit_log WHERE actorUserId=? AND requestId=? AND resourceType='system_setting' AND resourceId=? AND detailsJson->>'$.operation'='assistant_watermark_confirmed' LIMIT 1",
          [user.id, watermarkConfirmationId, key]
        );
        if (receipts[0]) {
          if (receipts[0].payloadHash !== payloadHash)
            throw new TRPCError({ code: "CONFLICT", message: "确认编号已用于另一份水印提案。" });
          await connection.commit();
          return { value: publicSystemSettingValue(key, existing), configToken: systemSettingConfigToken(key, existing), replayed: true };
        }
      }
      assertSystemSettingConfigToken(key, expectedConfigToken, existing);
      const merged: Record<string, unknown> = mergeSystemSettingValue(key, existing, value);
      if (llmCredential?.action === "replace") {
        merged.encryptedApiKey = encryptLlmApiKey(llmCredential.apiKey);
        merged.credentialRef = "";
      } else if (llmCredential?.action === "clear") delete merged.encryptedApiKey;
      const configToken = systemSettingConfigToken(key, merged);
      if (configToken !== expectedConfigToken) {
        await connection.query("INSERT INTO system_setting (`key`,valueJson,updatedByUserId) VALUES (?,?,?) ON DUPLICATE KEY UPDATE valueJson=VALUES(valueJson),updatedByUserId=VALUES(updatedByUserId),updatedAt=NOW()", [key, JSON.stringify(merged), user.id]);
      }
      if (configToken !== expectedConfigToken || watermarkConfirmationId) {
        await recordAuthorizationAudit({
          actorUserId: user.id, action: "user_updated", resourceType: "system_setting", resourceId: key,
          requestId: watermarkConfirmationId,
          details: watermarkConfirmationId
            ? { operation: "assistant_watermark_confirmed", payloadHash }
            : { operation: "setting_updated", ...(llmCredential ? { credentialAction: llmCredential.action } : {}) },
        }, connection);
      }
      await connection.commit();
      return { value: publicSystemSettingValue(key, merged), configToken };
    } catch (error) {
      await connection.rollback();
      const failure = error as { errno?: number; code?: string };
      const deadlock = failure.errno === 1213 || failure.code === "ER_LOCK_DEADLOCK";
      if (deadlock && attempt < 2) retry = true;
      else if (deadlock) throw new TRPCError({ code: "CONFLICT", message: "配置正被其他操作占用，本次未保存。请稍后重试，当前填写已保留。" });
      else throw error;
    } finally { connection.release(); }
    if (retry) await new Promise(resolve => setTimeout(resolve, (attempt + 1) * 10));
  }
  throw new Error("系统设置保存未完成。");
}

export async function listWorkDomains() {
  const [rows] = await db().query<mysql.RowDataPacket[]>(
    "SELECT d.*,u.name AS creatorName,u.username AS creatorUsername,(SELECT COUNT(*) FROM flow_project p WHERE p.domainId=d.id AND p.status='active') AS projectCount FROM work_domain d LEFT JOIN users u ON u.id=d.createdByUserId ORDER BY d.status,d.updatedAt DESC"
  );
  return rows;
}

export async function listActiveWorkDomains() {
  const [rows] = await db().query<mysql.RowDataPacket[]>(
    "SELECT id,code,name,description FROM work_domain WHERE status='active' ORDER BY code"
  );
  return rows;
}

export async function createWorkDomain(
  user: User,
  input: { code: string; name: string; description?: string }
) {
  const code = input.code.trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9_-]{1,63}$/.test(code))
    throw new Error(
      "工作域代号须以字母开头，且仅包含大写字母、数字、下划线或连字符。 "
    );
  const id = randomUUID();
  await db().query(
    "INSERT INTO work_domain (id,code,name,description,createdByUserId) VALUES (?,?,?,?,?)",
    [id, code, input.name.trim(), input.description?.trim() || null, user.id]
  );
  await recordAuthorizationAudit({
    actorUserId: user.id,
    action: "user_updated",
    resourceType: "work_domain",
    resourceId: id,
    details: { operation: "domain_created", code },
  });
  return id;
}

export async function updateWorkDomain(
  user: User,
  input: {
    id: string;
    name?: string;
    description?: string | null;
    status?: "active" | "disabled";
  }
) {
  const [rows] = await db().query<mysql.RowDataPacket[]>(
    "SELECT * FROM work_domain WHERE id=? LIMIT 1",
    [input.id]
  );
  const domain = rows[0];
  if (!domain) throw new Error("工作域不存在。 ");
  await db().query(
    "UPDATE work_domain SET name=?,description=?,status=?,updatedAt=NOW() WHERE id=?",
    [
      input.name?.trim() || domain.name,
      input.description === undefined
        ? domain.description
        : input.description?.trim() || null,
      input.status ?? domain.status,
      input.id,
    ]
  );
  await recordAuthorizationAudit({
    actorUserId: user.id,
    action: "user_updated",
    resourceType: "work_domain",
    resourceId: input.id,
    details: { operation: "domain_updated" },
  });
  return true;
}
