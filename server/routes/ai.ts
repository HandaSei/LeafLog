import { randomUUID } from "node:crypto";
import express, { type RequestHandler, type Router } from "express";
import { aiConfig, importBatch, providers, type AiSettings } from "@shared/ai-import";
import { requireRole } from "../auth";
import { pool } from "../storage";
import { reviewBatch } from "../services/ai-import";
import { callProvider, credentials, ImportError, openKey, scanInput, sealKey } from "../services/ai-provider";

type Stored = Omit<AiSettings, "configured"> & { encrypted: string };

async function savedConnection(owner: number) {
  const result = await pool.query<Stored>(
    "SELECT provider, model, encrypted_key AS encrypted, revision FROM ai_connections WHERE owner_account_id = $1", [owner],
  );
  return result.rows[0];
}

async function connection(owner: number, body: unknown) {
  const data = credentials.safeParse(body);
  if (!data.success) throw new ImportError("Check your provider, model ID and API key.");
  const { provider, model, apiKey } = data.data;
  if (apiKey) return { provider, model, apiKey };
  const existing = await savedConnection(owner);
  if (!existing || provider !== existing.provider) throw new ImportError("Enter a key for the selected provider.");
  return { provider, model, apiKey: openKey(owner, provider, existing.encrypted) };
}

// Limit only external AI calls per account. No IP limits on shared kiosks.
const calls = new Map<number, number>();
const limitCalls: RequestHandler = (req, res, next) => {
  const owner = req.session.userId!;
  const used = calls.get(owner) ?? 0;
  if (used >= 12) return res.status(429).json({ message: "Too many AI requests. Try again in a minute." });
  if (!used) setTimeout(() => calls.delete(owner), 60000).unref();
  calls.set(owner, used + 1);
  next();
};

function endpoint(run: (owner: number, body: unknown, signal: AbortSignal, zone: string | null) => Promise<unknown>): RequestHandler {
  return async (req, res) => {
    const controller = new AbortController();
    res.once("close", () => controller.abort());
    try {
      const result = await run(req.session.userId!, req.body, controller.signal, res.locals.accountZone);
      if (!res.destroyed) res.json(result);
    } catch (error) {
      if (res.destroyed) return;
      if (error instanceof ImportError) return res.status(error.status).json({ message: error.message });
      // Never send provider errors, document text or API keys to application logs.
      res.status(500).json({ message: "The request could not be completed. Refresh before retrying." });
    }
  };
}

export function registerAiRoutes(router: Router) {
  const ai = express.Router();
  router.use("/api/ai", requireRole("manager", "admin"), ai);
  const parse = express.json({ limit: "800kb", inflate: false });
  ai.get("/settings", endpoint(async owner => {
    const row = await savedConnection(owner);
    return row ? { configured: true, model: row.model, provider: row.provider, revision: row.revision }
      : { configured: false, provider: "openrouter", model: providers.openrouter.model, revision: "" };
  }));
  ai.put("/settings", parse, endpoint(async (owner, body) => {
    const config = await connection(owner, body);
    const revision = randomUUID();
    await pool.query(
      `INSERT INTO ai_connections (owner_account_id, provider, model, encrypted_key, revision)
       VALUES ($1, $2, $3, $4, $5) ON CONFLICT (owner_account_id) DO UPDATE SET
       provider = excluded.provider, model = excluded.model, encrypted_key = excluded.encrypted_key, revision = excluded.revision`,
      [owner, config.provider, config.model, sealKey(owner, config), revision],
    );
    return { configured: true, model: config.model, provider: config.provider, revision };
  }));
  ai.delete("/settings", endpoint(async owner => {
    await pool.query("DELETE FROM ai_connections WHERE owner_account_id = $1", [owner]);
    return { configured: false, provider: "openrouter", model: providers.openrouter.model, revision: "" };
  }));
  ai.post("/test", limitCalls, parse, endpoint(async (owner, body, signal) => {
    await callProvider(await connection(owner, body), undefined, signal);
    return { ok: true };
  }));
  ai.post("/scan", limitCalls, express.json({ limit: "7mb", inflate: false }), endpoint(async (owner, body, signal) => {
    const input = scanInput.safeParse(body);
    if (!input.success) throw new ImportError("Choose a supported file or paste a smaller export.");
    const row = await savedConnection(owner);
    if (!row || row.revision !== input.data.revision) {
      throw new ImportError("AI settings changed. Reopen this import to check the destination.", 409);
    }
    const config = aiConfig.parse(row);
    return callProvider({ ...config, apiKey: openKey(owner, row.provider, row.encrypted) }, input.data, signal);
  }));
  for (const route of ["review", "import"]) {
    ai.post("/" + route, parse, endpoint(async (owner, body, _signal, zone) => {
      const input = importBatch.safeParse(body);
      if (!input.success) throw new ImportError("Check the selected rows, names, dates and times.");
      return reviewBatch(owner, zone, input.data, route === "import");
    }));
  }
  ai.use(((err, _req, res, _next) => {
    const large = err.status === 413;
    res.status(large ? 413 : 400).json({ message: large ? "Split this file into smaller parts." : "Invalid AI request." });
  }) as express.ErrorRequestHandler);
}
