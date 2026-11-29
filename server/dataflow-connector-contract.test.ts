import { afterEach, describe, expect, it, vi } from "vitest";
import { connectorAllowedHost } from "./dataflow-execution";
import { prepareReadOnlyDataflowSql } from "./dataflow-sql-binding";

describe("dataflow connector contract", () => {
  afterEach(() => vi.unstubAllEnvs());
  it("only allows configured read connector hosts", () => {
    vi.stubEnv("DATA_CONNECTOR_ALLOWED_HOSTS", " mysql,reporting ");
    expect(connectorAllowedHost("reporting")).toBeTruthy();
    expect(connectorAllowedHost("unconfigured")).toBeFalsy();
  });

  it("binds named SQL parameters instead of interpolating values", () => {
    const query = "SELECT ':literal' AS label, :amount AS amount, :amount AS repeated";
    for (const sqlMode of [false, true]) {
      expect(prepareReadOnlyDataflowSql(query, { amount: 45 }, sqlMode)).toEqual({
        sql: "SELECT ':literal' AS label, ? AS amount, ? AS repeated", values: [45, 45],
      });
    }
  });
});
