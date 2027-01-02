import express, { type Request, Response, NextFunction } from "express";
import { apiOriginGuard } from "./api-origin";
import compression from "compression";
import { registerRoutes } from "./routes";
import { serveStatic } from "./static";
import { createServer } from "http";
import { runMigrations, seedDatabase } from "./seed";

const app = express();
app.set("trust proxy", 1);
const httpServer = createServer(app);

declare module "http" {
  interface IncomingMessage {
    rawBody: unknown;
  }
}

// Compress only /api JSON responses. We deliberately do NOT compress Vite's dev
// module output or the static client bundle here — Vite/the static layer handles
// that itself, and wrapping their streams can corrupt ESM modules in dev (causing
// "dispatcher is null" style React errors). SSE is also explicitly excluded.
const compressionMiddleware = compression({
  filter: (req, res) => {
    if (req.path.endsWith("/stream") || req.headers.accept?.includes("text/event-stream")) {
      return false;
    }
    const contentType = res.getHeader("Content-Type");
    if (typeof contentType === "string" && contentType.includes("text/event-stream")) {
      return false;
    }
    return compression.filter(req, res);
  },
});
app.use((req, res, next) => {
  if (req.path.startsWith("/api")) {
    return compressionMiddleware(req, res, next);
  }
  next();
});

app.use("/api", apiOriginGuard());

const parseJson = express.json({
  verify: (req, _res, buf) => {
    req.rawBody = buf;
  },
});
// AI requests have their own bounded, authenticated parser. Do not retain a raw copy.
app.use((req, res, next) => req.path.startsWith("/api/ai/") ? next() : parseJson(req, res, next));

app.use(express.urlencoded({ extended: false }));

export function log(message: string, source = "express") {
  const formattedTime = new Date().toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
    hour12: true,
  });

  console.log(`${formattedTime} [${source}] ${message}`);
}

app.use((req, res, next) => {
  const start = Date.now();
  const path = req.path;

  res.on("finish", () => {
    const duration = Date.now() - start;
    if (path.startsWith("/api")) {
      log(`${req.method} ${path} ${res.statusCode} in ${duration}ms`);
    }
  });

  next();
});

(async () => {
  await runMigrations();
  if (process.env.NODE_ENV === "development") {
    await seedDatabase();
  }
  await registerRoutes(httpServer, app);

  app.use((err: any, _req: Request, res: Response, next: NextFunction) => {
    const status = err.status || err.statusCode || 500;
    const production = process.env.NODE_ENV === "production";
    const message = production
      ? (status >= 500 ? "Internal Server Error" : "Invalid request")
      : err.message || "Internal Server Error";
    // Database exceptions and parser errors can contain private request values.
    console.error("Request failed:", production ? { status, name: err.name, code: err.code } : err);

    if (res.headersSent) {
      return next(err);
    }

    return res.status(status).json({ message });
  });

  // importantly only setup vite in development and after
  // setting up all the other routes so the catch-all route
  // doesn't interfere with the other routes
  if (process.env.NODE_ENV === "production") {
    serveStatic(app);
  } else {
    const { setupVite } = await import("./vite");
    await setupVite(httpServer, app);
  }

  // ALWAYS serve the app on the port specified in the environment variable PORT
  // Other ports are firewalled. Default to 5000 if not specified.
  // this serves both the API and the client.
  // It is the only port that is not firewalled.
  const port = parseInt(process.env.PORT || "5000", 10);
  httpServer.listen(
    {
      port,
      host: "0.0.0.0",
      reusePort: true,
    },
    () => {
      log(`serving on port ${port}`);
    },
  );
})();
