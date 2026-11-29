import { EventEmitter } from "node:events";
import { createServer } from "node:http";
import express from "express";
import { TRPCError } from "@trpc/server";
import { afterEach, expect, it, vi } from "vitest";
import { registerAssistantJobEvents } from "./assistant-job-events";
import { authenticatedRequestUser } from "./_core/context";
import { assistantJobUpdates, getAssistantJob } from "./assistant-jobs";

vi.mock("./_core/context", () => ({ authenticatedRequestUser: vi.fn() }));
vi.mock("./assistant-jobs", async () => ({
  getAssistantJob: vi.fn(),
  assistantJobUpdates: new (await import("node:events")).EventEmitter(),
}));
afterEach(() => vi.resetAllMocks());

it("首帧和重连读取同一作业，后续推送重核会话和项目授权", async () => {
  const app = express();
  const shutdown = registerAssistantJobEvents(app);
  const server = createServer(app);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const location = server.address();
  if (!location || typeof location === "string")
    throw new Error("缺少测试端口");
  const url =
    "http://127.0.0.1:" +
    location.port +
    "/api/assistant/jobs/session-test/1234567890123456/events";
  const actor = { id: 4 } as NonNullable<
    Awaited<ReturnType<typeof authenticatedRequestUser>>
  >;
  const job = {
    id: "job-test",
    status: "running",
    phase: "model",
    retryAt: null,
    targetRef: "private-target",
  } as NonNullable<Awaited<ReturnType<typeof getAssistantJob>>>;
  const changes: EventEmitter = assistantJobUpdates;
  try {
    vi.mocked(authenticatedRequestUser).mockResolvedValue(null);
    expect((await fetch(url)).status).toBe(401);
    expect(getAssistantJob).not.toHaveBeenCalled();
    vi.mocked(authenticatedRequestUser).mockResolvedValue(actor);
    vi.mocked(getAssistantJob).mockResolvedValue(job);
    const response = await fetch(url);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const reader = response
      .body!.pipeThrough(new TextDecoderStream())
      .getReader();
    async function frame(value: string) {
      let data = "";
      while (!data.includes(value)) {
        const chunk = await reader.read();
        if (chunk.done) throw new Error("事件流提前结束");
        data += chunk.value;
      }
      expect(data).not.toContain("private-target");
    }
    await frame('"phase":"model"');
    vi.mocked(getAssistantJob).mockResolvedValue({
      ...job,
      phase: "validating",
    });
    changes.emit(job.id);
    await frame('"phase":"validating"');
    vi.mocked(getAssistantJob).mockRejectedValue(
      new TRPCError({ code: "FORBIDDEN" })
    );
    changes.emit(job.id);
    await frame("event: unavailable");
    expect((await reader.read()).done).toBe(true);
    expect((await fetch(url)).status).toBe(403);
    vi.mocked(getAssistantJob).mockResolvedValue({
      ...job,
      status: "completed",
      phase: null,
    });
    expect(await (await fetch(url)).text()).toContain('"status":"completed"');
    expect(changes.listenerCount(job.id)).toBe(0);
  } finally {
    shutdown();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
