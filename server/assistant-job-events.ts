import { TRPCError } from "@trpc/server";
import type { Express, Request } from "express";
import {
  assistantJobActive,
  type AssistantJobProgress,
} from "../shared/assistant-job";
import { resourceRequestKeyPattern } from "../shared/resource-creation";
import { authenticatedRequestUser } from "./_core/context";
import { assistantJobUpdates, getAssistantJob } from "./assistant-jobs";

async function readProgress(
  req: Request,
  sessionId: string,
  requestId: string
) {
  const user = await authenticatedRequestUser(req);
  if (!user) throw new TRPCError({ code: "UNAUTHORIZED" });
  const job = await getAssistantJob(user, sessionId, requestId);
  if (!job) throw new TRPCError({ code: "NOT_FOUND" });
  return { userId: user.id, job };
}

export function registerAssistantJobEvents(app: Express) {
  const connections = new Map<() => void, number>();
  app.get(
    "/api/assistant/jobs/:sessionId/:requestId/events",
    async (req, res) => {
      const { sessionId, requestId } = req.params;
      res.setHeader("Cache-Control", "private, no-store, no-transform");
      if (req.method !== "GET") {
        res.set("Allow", "GET").sendStatus(405);
        return;
      }
      if (
        !/^[a-zA-Z0-9_-]{1,128}$/.test(sessionId) ||
        !resourceRequestKeyPattern.test(requestId)
      ) {
        res.sendStatus(400);
        return;
      }
      let closed = false;
      let dirty = false;
      let wake: (() => void) | undefined;
      let jobId: string | undefined;
      const changed = () => {
        dirty = true;
        wake?.();
      };
      const close = () => {
        closed = true;
        wake?.();
      };
      res.once("close", close);
      try {
        let current = await readProgress(req, sessionId, requestId);
        if (closed) return;
        if (
          connections.size >= 128 ||
          Array.from(connections.values()).filter(id => id === current.userId)
            .length >= 4
        ) {
          res.status(429).set("Retry-After", "5").end();
          return;
        }
        connections.set(close, current.userId);
        jobId = current.job.id;
        assistantJobUpdates.on(jobId, changed);
        res.set({
          "Content-Type": "text/event-stream; charset=utf-8",
          "X-Accel-Buffering": "no",
        });
        res.flushHeaders();
        res.write("retry: 1500\n\n");
        const until = Date.now() + 90_000;
        let previous = "";
        while (!closed) {
          const { status, phase, retryAt } = current.job;
          const data = JSON.stringify({
            status,
            phase,
            retryAt,
          } satisfies AssistantJobProgress);
          if (
            !res.write(
              data === previous ? ": keep-alive\n\n" : "data: " + data + "\n\n"
            )
          )
            break;
          previous = data;
          if (!assistantJobActive(status) || Date.now() >= until) break;
          // Local workers wake immediately. Another process, a reconnect or a lost
          // notification is reconciled against the same authorized durable job.
          if (!dirty)
            await new Promise<void>(resolve => {
              const timer = setTimeout(() => wake?.(), 4_000);
              wake = () => {
                clearTimeout(timer);
                wake = undefined;
                resolve();
              };
            });
          if (closed) break;
          dirty = false;
          current = await readProgress(req, sessionId, requestId);
        }
      } catch (error) {
        const status =
          error instanceof TRPCError
            ? ((
                { UNAUTHORIZED: 401, FORBIDDEN: 403, NOT_FOUND: 404 } as Record<
                  string,
                  number
                >
              )[error.code] ?? 503)
            : 503;
        if (!closed && !res.headersSent) res.sendStatus(status);
        else if (!closed && status !== 503)
          res.write("event: unavailable\ndata: {}\n\n");
      } finally {
        if (jobId) assistantJobUpdates.off(jobId, changed);
        connections.delete(close);
        res.off("close", close);
        if (!res.destroyed && !res.writableEnded) res.end();
      }
    }
  );
  return () => {
    connections.forEach((_id, close) => close());
  };
}
