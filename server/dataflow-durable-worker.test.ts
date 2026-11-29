import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const dataflowSource = readFileSync(
  new URL("./p2-service.ts", import.meta.url),
  "utf8"
);
const workerSource = readFileSync(
  new URL("./workflow-worker.ts", import.meta.url),
  "utf8"
);

describe("durable dataflow worker contract", () => {
  it("creates the run and its root job in the same transaction", () => {
    const runInsert = dataflowSource.indexOf("INSERT INTO dataflow_run (");
    const jobInsert = dataflowSource.indexOf("INSERT INTO dataflow_run_job (");
    const commit = dataflowSource.indexOf(
      "await connection.commit();",
      runInsert
    );
    expect(runInsert).toBeGreaterThanOrEqual(0);
    expect(jobInsert).toBeGreaterThan(runInsert);
    expect(jobInsert).toBeLessThan(commit);
  });

  it("is polled by the process worker instead of relying on request lifetime", () => {
    expect(workerSource).toContain("runDataflowJobOnce");
    expect(workerSource).toContain("runDataSourceTestJobOnce");
    expect(workerSource).toContain(
      "export async function runDataflowWorkerOnce()"
    );
    expect(workerSource).toContain(
      "export async function runSourceTestWorkerOnce()"
    );
    expect(workerSource).toContain("if (dataflowProcessing) return false");
    expect(workerSource).toContain("if (sourceTestProcessing) return false");
  });
});
