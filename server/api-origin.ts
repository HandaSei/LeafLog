import cors from "cors";
import type { RequestHandler } from "express";

export function apiOriginGuard(env: NodeJS.ProcessEnv = process.env): RequestHandler {
  const trusted = new Set([
    "capacitor://localhost", "https://localhost", "http://localhost",
    "https://leaflog.org", "https://www.leaflog.org",
  ]);
  const domains = [env.REPLIT_DEV_DOMAIN, env.REPLIT_DOMAINS].join(",").split(",");
  for (const host of domains) {
    if (host.trim()) trusted.add("https://" + host.trim().toLowerCase());
  }
  for (const item of (env.ALLOWED_ORIGINS ?? "").split(",")) {
    const origin = item.trim();
    if (/^https?:\/\/[^/]+$/.test(origin)) trusted.add(origin);
  }

  const allowCors = cors({ origin: true, credentials: true });
  return (req, res, next) => {
    const origin = req.get("Origin");
    if (!origin) {
      // Same-origin reads and non-browser clients may not send Origin.
      if (req.get("Sec-Fetch-Site") === "cross-site" && !["GET", "HEAD", "OPTIONS"].includes(req.method)) {
        return res.status(403).json({ message: "Origin not allowed" });
      }
      return next();
    }

    const host = req.get("host")?.toLowerCase();
    const localDev = env.NODE_ENV !== "production" && /^https?:\/\/localhost:\d+$/.test(origin);
    const sameOrigin = host && origin === req.protocol + "://" + host;
    // Refusing CORS headers alone does not stop a browser from submitting a write.
    if (!sameOrigin && !trusted.has(origin) && !localDev) {
      return res.status(403).json({ message: "Origin not allowed" });
    }
    return allowCors(req, res, next);
  };
}
