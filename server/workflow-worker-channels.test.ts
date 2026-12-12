import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  commit: vi.fn(),
  rollback: vi.fn(),
  dataflow: vi.fn(),
  sourceTest: vi.fn(),
  schedules: vi.fn(),
  execute: vi.fn(),
  notify: vi.fn(),
}));
vi.mock("./_core/notification", () => ({ notifyOwner: mocks.notify }));
vi.mock("./assistant-job-worker", () => ({
  startAssistantWorker: vi.fn(),
  stopAssistantWorker: vi.fn(),
}));
vi.mock("./dataflow-artifact-store", () => ({
  collectOrphanDataflowFiles: async () => {},
}));
vi.mock("./db", () => ({
  getSharedPool: () => ({
    query: mocks.query,
    execute: mocks.query,
    getConnection: async () => ({
      query: mocks.query,
      beginTransaction: vi.fn(),
      commit: mocks.commit,
      rollback: mocks.rollback,
      release: vi.fn(),
    }),
  }),
}));
vi.mock("./workflow-engine", () => ({
  executePreparedWorkflowRun: mocks.execute,
  markWorkflowRunFailed: vi.fn(),
  reconcileDueWorkflowWaits: async () => 0,
  reconcileDueWorkflowTaskSchedules: async () => 0,
  reconcileWorkflowContinuations: async () => 0,
  submitWorkflowRun: vi.fn(),
  WorkflowExecutionInjectedCrash: class extends Error {},
}));
vi.mock("./p2-service", () => ({
  queueDueNativeDataflowsOnce: mocks.schedules,
  runDataflowJobOnce: mocks.dataflow,
  runDataSourceTestJobOnce: mocks.sourceTest,
}));

let worker: typeof import("./workflow-worker");
let releases: Array<() => void>;
let inFlight: Array<Promise<unknown>>;
function hold() {
  let resolve!: (value: boolean) => void;
  const promise = new Promise<boolean>(done => {
    resolve = done;
  });
  releases.push(() => resolve(false));
  return { promise, resolve };
}
beforeEach(async () => {
  vi.resetModules();
  vi.resetAllMocks();
  releases = [];
  inFlight = [];
  mocks.query.mockImplementation(async (sql: string) =>
    sql.trimStart().startsWith("SELECT") ? [[]] : [{ affectedRows: 0 }]
  );
  mocks.dataflow.mockResolvedValue(false);
  mocks.sourceTest.mockResolvedValue(false);
  mocks.schedules.mockResolvedValue(0);
  vi.stubEnv("WORKFLOW_WORKER_CONCURRENCY", "4");
  vi.stubEnv("WORKFLOW_WORKER_POLL_MS", "30000");
  vi.stubEnv("FLOW_PROCESS_ROLE", "all");
  worker = await import("./workflow-worker");
});
afterEach(async () => {
  releases.forEach(release => release());
  await Promise.allSettled(inFlight);
  await worker.stopWorkflowWorker(1000);
  vi.unstubAllEnvs();
});

it("数据作业等待时，状态/控制轮询和源测试仍可独立推进", async () => {
  const blocked = hold();
  mocks.dataflow.mockReturnValue(blocked.promise);
  const data = worker.runDataflowWorkerOnce();
  inFlight.push(data);
  expect(worker.getWorkflowWorkerStatus().channels.dataflow).toBe(true);
  expect(await worker.runWorkflowWorkerOnce()).toBe(false);
  expect(mocks.schedules).toHaveBeenCalledOnce();
  expect(await worker.runSourceTestWorkerOnce()).toBe(false);
  expect(mocks.sourceTest).toHaveBeenCalledOnce();
  expect(worker.getWorkflowWorkerStatus().processing).toBe(true);
  blocked.resolve(true);
  expect(await data).toBe(true);
  expect(worker.getWorkflowWorkerStatus().processing).toBe(false);
});

it.each(["dataflow", "sourceTest"] as const)(
  "%s忙时不重复领取，完成后允许下一次领取",
  async channel => {
    const blocked = hold();
    mocks[channel].mockReturnValueOnce(blocked.promise);
    const poll =
      channel === "dataflow"
        ? worker.runDataflowWorkerOnce
        : worker.runSourceTestWorkerOnce;
    const first = poll();
    inFlight.push(first);
    expect(await poll()).toBe(false);
    expect(mocks[channel]).toHaveBeenCalledOnce();
    blocked.resolve(true);
    expect(await first).toBe(true);
    expect(await poll()).toBe(false);
    expect(mocks[channel]).toHaveBeenCalledTimes(2);
  }
);

it("通道失败释放占用，不阻塞其他通道或下一次执行", async () => {
  mocks.dataflow.mockRejectedValueOnce(new Error("connector failed"));
  await expect(worker.runDataflowWorkerOnce()).rejects.toThrow(
    "connector failed"
  );
  expect(worker.getWorkflowWorkerStatus().channels.dataflow).toBe(false);
  expect(await worker.runSourceTestWorkerOnce()).toBe(false);
  expect(await worker.runDataflowWorkerOnce()).toBe(false);
});

it("停机覆盖数据通道，超时不伪报完成，停止后不再唤醒任务", async () => {
  const blocked = hold();
  mocks.dataflow.mockReturnValueOnce(blocked.promise);
  const data = worker.runDataflowWorkerOnce();
  inFlight.push(data);
  await expect(worker.stopWorkflowWorker(0)).rejects.toThrow("仍在执行");
  expect(worker.getWorkflowWorkerStatus().processing).toBe(true);
  worker.wakeWorkflowWorker();
  await Promise.resolve();
  expect(mocks.schedules).not.toHaveBeenCalled();
  blocked.resolve(false);
  await data;
  await expect(worker.stopWorkflowWorker(1000)).resolves.toBeUndefined();
});

it("已排队的唤醒在停机后也不再启动任何通道", async () => {
  vi.stubEnv("WORKFLOW_WORKER_ENABLED", "true");
  worker.wakeWorkflowWorker();
  await worker.stopWorkflowWorker(0);
  await Promise.resolve();
  expect(mocks.dataflow).not.toHaveBeenCalled();
  expect(mocks.sourceTest).not.toHaveBeenCalled();
  expect(mocks.schedules).not.toHaveBeenCalled();
});

it("唤醒并行启动有界通道，重复唤醒不重复领取忙任务", async () => {
  vi.stubEnv("WORKFLOW_WORKER_ENABLED", "true");
  const data = hold(),
    source = hold();
  mocks.dataflow.mockReturnValue(data.promise);
  mocks.sourceTest.mockReturnValue(source.promise);
  worker.wakeWorkflowWorker();
  await Promise.resolve();
  expect(mocks.dataflow).toHaveBeenCalledTimes(4);
  expect(mocks.sourceTest).toHaveBeenCalledOnce();
  await vi.waitFor(() => expect(mocks.schedules).toHaveBeenCalledOnce());
  worker.wakeWorkflowWorker();
  await Promise.resolve();
  expect(mocks.dataflow).toHaveBeenCalledTimes(4);
  expect(mocks.sourceTest).toHaveBeenCalledOnce();
});

it("正常停机等待源测试结束，而不是只等待状态/控制通道", async () => {
  const source = hold();
  mocks.sourceTest.mockReturnValueOnce(source.promise);
  const running = worker.runSourceTestWorkerOnce();
  inFlight.push(running);
  let stopped = false;
  const stopping = worker.stopWorkflowWorker(1000).then(() => {
    stopped = true;
  });
  inFlight.push(stopping);
  await Promise.resolve();
  expect(stopped).toBe(false);
  source.resolve(false);
  await stopping;
  expect(stopped).toBe(true);
  expect(worker.getWorkflowWorkerStatus().processing).toBe(false);
});

it("批次中一个作业失败时仍等待其他租约持有者结束", async () => {
  vi.stubEnv("WORKFLOW_WORKER_ENABLED", "true");
  const blocked = hold();
  mocks.dataflow.mockRejectedValueOnce(new Error("one job failed"));
  mocks.dataflow.mockReturnValueOnce(blocked.promise);
  worker.wakeWorkflowWorker();
  await vi.waitFor(() => expect(mocks.dataflow).toHaveBeenCalledTimes(4));
  await expect(worker.stopWorkflowWorker(0)).rejects.toThrow("仍在执行");
  expect(worker.getWorkflowWorkerStatus().channels.dataflow).toBe(true);
  blocked.resolve(false);
  await vi.waitFor(() => {
    expect(worker.getWorkflowWorkerStatus().channels.dataflow).toBe(false);
    expect(worker.getWorkflowWorkerStatus().lastError).toContain(
      "one job failed"
    );
  });
});

function startWorker() {
  vi.stubEnv("WORKFLOW_WORKER_ENABLED", "true");
  vi.stubEnv("DATABASE_URL", "mysql://unused:test@localhost/unused");
  worker.startWorkflowWorker();
}

it("拆分部署的 Web 进程只提交作业，显式唤醒和启动都不会本地领取", async () => {
  vi.stubEnv("FLOW_PROCESS_ROLE", "web");
  startWorker();
  worker.wakeWorkflowWorker();
  await new Promise(resolve => setImmediate(resolve));
  expect(worker.getWorkflowWorkerStatus()).toMatchObject({
    started: false,
    processing: false,
  });
  expect(mocks.query).not.toHaveBeenCalled();
  expect(mocks.schedules).not.toHaveBeenCalled();
  expect(mocks.dataflow).not.toHaveBeenCalled();
  expect(mocks.sourceTest).not.toHaveBeenCalled();
});

it("独立 Worker 退出时，慢作业超过五秒仍等到写完回执才移除心跳", async () => {
  vi.stubEnv("FLOW_PROCESS_ROLE", "worker");
  vi.stubEnv("WORKFLOW_WORKER_ENABLED", "true");
  vi.stubEnv("WORKER_HEALTH_PORT", "0");
  vi.stubEnv("DATABASE_URL", "mysql://unused:test@localhost/unused");
  const { startStandaloneWorker } = await import("./worker-presence");
  const slow = hold();
  queueJobs(2);
  mocks.execute
    .mockImplementationOnce(async () => {
      await slow.promise;
      return { status: "success" };
    })
    .mockResolvedValue({ status: "success" });
  const stop = await startStandaloneWorker();
  try {
    await vi.waitFor(() =>
      expect(worker.getWorkflowWorkerStatus().processedJobs).toBe(1)
    );
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    const stopped = stop();
    const removed = () =>
      mocks.query.mock.calls.some(([sql]) =>
        sql.startsWith("DELETE FROM worker_heartbeat WHERE id=")
      );
    await vi.advanceTimersByTimeAsync(5100);
    expect(worker.getWorkflowWorkerStatus()).toMatchObject({
      started: false,
      processing: true,
    });
    expect(removed()).toBe(false);
    slow.resolve(true);
    await vi.advanceTimersByTimeAsync(100);
    await stopped;
    expect(removed()).toBe(true);
    expect(worker.getWorkflowWorkerStatus().processedJobs).toBe(2);
  } finally {
    vi.useRealTimers();
    slow.resolve(true);
    if (worker.getWorkflowWorkerStatus().started) await stop();
  }
});

it("慢数据作业不占用已释放的槽位，空队列不持续轮询", async () => {
  const slow = hold(),
    next = hold();
  mocks.dataflow
    .mockReturnValueOnce(slow.promise)
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce(false)
    .mockResolvedValueOnce(false)
    .mockReturnValueOnce(next.promise);
  startWorker();
  await vi.waitFor(() => expect(mocks.dataflow).toHaveBeenCalledTimes(5));
  expect(await worker.runDataflowWorkerOnce()).toBe(false);
  expect(worker.getWorkflowWorkerStatus().channels.dataflow).toBe(true);
  next.resolve(false);
  slow.resolve(false);
  await vi.waitFor(() =>
    expect(worker.getWorkflowWorkerStatus().channels.dataflow).toBe(false)
  );
  await new Promise(resolve => setImmediate(resolve));
  expect(mocks.dataflow).toHaveBeenCalledTimes(5);
  expect(mocks.schedules).toHaveBeenCalledOnce();
  expect(mocks.sourceTest).toHaveBeenCalledOnce();
});

function queueJobs(count: number) {
  let claims = 0;
  mocks.query.mockImplementation(async (sql: string) => {
    if (
      sql.includes(
        "SELECT j.id,j.runId,j.attempt,j.maxAttempts,j.checkpointJson"
      )
    ) {
      if (claims >= count) return [[]];
      const id = String(++claims);
      return [[{ id, runId: id, attempt: 0, maxAttempts: 3 }]];
    }
    return sql.trimStart().startsWith("SELECT") ? [[]] : [{ affectedRows: 1 }];
  });
}

it("领取空结果返回前收到的唤醒会合并补查，不会并行抢占或丢失", async () => {
  queueJobs(1);
  const claiming = hold();
  let first = true;
  const query = mocks.query.getMockImplementation()!;
  mocks.query.mockImplementation(async (sql: string) => {
    if (first && sql.includes("j.attempt,j.maxAttempts,j.checkpointJson")) {
      first = false;
      await claiming.promise;
      return [[]];
    }
    return query(sql);
  });
  mocks.execute.mockResolvedValue({ status: "success" });
  startWorker();
  await vi.waitFor(() => expect(first).toBe(false));
  for (let i = 0; i < 5; i++) worker.wakeWorkflowWorker();
  await new Promise(resolve => setImmediate(resolve));
  expect(mocks.execute).not.toHaveBeenCalled();
  claiming.resolve(false);
  await vi.waitFor(() =>
    expect(worker.getWorkflowWorkerStatus().processedJobs).toBe(1)
  );
  expect(mocks.execute).toHaveBeenCalledOnce();
  expect(mocks.schedules).toHaveBeenCalledOnce();
});

it("停机期间完成的领取会执行完毕，同时停止领取下一项", async () => {
  queueJobs(3);
  const claiming = hold();
  const query = mocks.query.getMockImplementation()!;
  mocks.query.mockImplementation(async (sql: string) => {
    if (sql.includes("SET status='leased',attempt=attempt+1"))
      await claiming.promise;
    return query(sql);
  });
  mocks.execute.mockResolvedValue({ status: "success" });
  startWorker();
  await vi.waitFor(() =>
    expect(
      mocks.query.mock.calls.some(([sql]) =>
        sql.includes("SET status='leased',attempt=attempt+1")
      )
    ).toBe(true)
  );
  const stopped = worker.stopWorkflowWorker();
  claiming.resolve(true);
  await stopped;
  expect(mocks.execute).toHaveBeenCalledOnce();
  expect(worker.getWorkflowWorkerStatus()).toMatchObject({
    processing: false,
    processedJobs: 1,
  });
});

it("满载时只补空出的流程槽位，停机等在途作业且不再领取", async () => {
  queueJobs(7);
  const gates = Array.from({ length: 7 }, () => hold());
  mocks.execute.mockImplementation(async ({ runId }) => {
    await gates[Number(runId) - 1].promise;
    return { status: "success" };
  });
  startWorker();
  await vi.waitFor(() => expect(mocks.execute).toHaveBeenCalledTimes(4));
  gates[1].resolve(true);
  await vi.waitFor(() => expect(mocks.execute).toHaveBeenCalledTimes(5));
  for (let i = 0; i < 5; i++) worker.wakeWorkflowWorker();
  await new Promise(resolve => setImmediate(resolve));
  expect(mocks.execute).toHaveBeenCalledTimes(5);
  expect(mocks.schedules).toHaveBeenCalledOnce();
  expect(await worker.drainWorkflowJobs()).toBe(0);
  await expect(worker.stopWorkflowWorker(0)).rejects.toThrow("仍在执行");
  gates.forEach(gate => gate.resolve(true));
  await worker.stopWorkflowWorker();
  expect(worker.getWorkflowWorkerStatus()).toMatchObject({
    processing: false,
    processedJobs: 5,
  });
  expect(mocks.execute).toHaveBeenCalledTimes(5);
});

it("通知正在等待外部回执时，流程仍可领取，停机仍等待回执", async () => {
  queueJobs(1);
  const notify = hold();
  mocks.notify.mockReturnValueOnce(notify.promise);
  mocks.execute.mockResolvedValue({ status: "success" });
  const query = mocks.query.getMockImplementation()!;
  let sent = false;
  mocks.query.mockImplementation(async (sql: string) => {
    if (!sent && sql.includes("FROM workflow_outbox_event")) {
      sent = true;
      return [
        [
          {
            id: "n",
            eventType: "workflow.run.failed.notification",
            payloadJson: { title: "提醒", content: "失败" },
            attempt: 0,
            maxAttempts: 3,
          },
        ],
      ];
    }
    return query(sql);
  });
  startWorker();
  await vi.waitFor(() => expect(mocks.notify).toHaveBeenCalledOnce());
  await vi.waitFor(() =>
    expect(worker.getWorkflowWorkerStatus().processedJobs).toBe(1)
  );
  await expect(worker.stopWorkflowWorker(0)).rejects.toThrow("仍在执行");
  notify.resolve(true);
  await worker.stopWorkflowWorker();
  expect(mocks.notify).toHaveBeenCalledOnce();
});
