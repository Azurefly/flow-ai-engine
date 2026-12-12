import "dotenv/config";
import express from "express";
import { createServer } from "http";
import net from "net";
import { createExpressMiddleware } from "@trpc/server/adapters/express";
import { registerOAuthRoutes } from "./oauth";
import { registerStorageProxy } from "./storageProxy";
import { appRouter } from "../routers";
import { createContext } from "./context";
import { serveStatic, setupVite } from "./vite";
import { handleDataflowScheduleCallback } from "../p2-service";
import { startWorkflowWorker, stopWorkflowWorker } from "../workflow-worker";
import { startAssistantWorker, stopAssistantWorker } from "../assistant-job-worker";
import { registerHealthRoutes } from "../health-routes";
import { startStandaloneWorker } from "../worker-presence";
import { registerAssistantJobEvents } from "../assistant-job-events";
import { validateEnv } from "./env";
import { closeSharedPool } from "../db";
import { handleRequestBodyError } from "./request-body-error";
import {
  enforceTrustedOrigin,
  requestCorrelation,
  securityHeaders,
} from "./http-security";

function isPortAvailable(port: number, host?: string): Promise<boolean> {
  return new Promise(resolve => {
    const server = net.createServer();
    server.listen({ port, host }, () => {
      server.close(() => resolve(true));
    });
    server.on("error", () => resolve(false));
  });
}

async function findAvailablePort(startPort: number = 3000, host?: string): Promise<number> {
  for (let port = startPort; port < startPort + 20; port++) {
    if (await isPortAvailable(port, host)) {
      return port;
    }
  }
  throw new Error(`No available port found starting from ${startPort}`);
}

async function startServer() {
  validateEnv();
  const app = express();
  const server = createServer(app);
  app.use(requestCorrelation);
  app.use(securityHeaders);
  app.use(enforceTrustedOrigin);
  app.use(express.json({ limit: "2mb" }));
  app.use(express.urlencoded({ limit: "256kb", extended: true }));
  app.use(handleRequestBodyError);
  registerHealthRoutes(app);
  const closeAssistantStreams = registerAssistantJobEvents(app);
  registerStorageProxy(app);
  registerOAuthRoutes(app);
  app.post("/api/scheduled/dataflow", handleDataflowScheduleCallback);
  // tRPC API
  app.use(
    "/api/trpc",
    createExpressMiddleware({
      router: appRouter,
      createContext,
    })
  );
  // development mode uses Vite, production mode uses static files
  if (process.env.NODE_ENV === "development") {
    await setupVite(app, server);
  } else {
    serveStatic(app);
  }

  const preferredPort = parseInt(process.env.PORT || "3000");
  const host = process.env.FLOW_LISTEN_HOST?.trim() || undefined;
  const port = await findAvailablePort(preferredPort, host);

  if (port !== preferredPort) {
    console.log(`Port ${preferredPort} is busy, using port ${port} instead`);
  }

  server.listen({ port, host }, () => {
    console.log(`Server running on http://localhost:${port}/`);
    if (process.env.FLOW_PROCESS_ROLE !== "web") {
      startWorkflowWorker();
      startAssistantWorker();
    }
  });

  const shutdown = () => {
    closeAssistantStreams();
    server.close(async () => {
      try {
        await Promise.all([stopWorkflowWorker(Infinity), stopAssistantWorker()]);
        await closeSharedPool();
      } catch (err) {
        console.error("[Shutdown] Error during graceful shutdown:", err);
      }
    });
  };
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
}

if (process.argv.includes("--worker")) {
  validateEnv();
  startStandaloneWorker().then(stop => {
    const shutdown = () => {
      void stop().then(closeSharedPool).catch(error => {
        process.exitCode = 1;
        console.error("[Shutdown] Error stopping worker:", error);
      });
    };
    process.once("SIGTERM", shutdown);
    process.once("SIGINT", shutdown);
  }).catch(error => { console.error(error); process.exit(1); });
} else if (process.argv.includes("--assistant-worker")) {
  validateEnv();
  startAssistantWorker(true);
  const shutdown = () => void stopAssistantWorker().then(closeSharedPool);
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
} else {
  startServer().catch(console.error);
}
