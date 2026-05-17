/**
 * index.ts — HTTP entry point for the email-triage-agent backend.
 *
 * Boots an Express server that exposes three route groups:
 *   - /emails  : CRUD-ish access to the ingested email corpus (SQLite).
 *   - /agent   : endpoints that invoke the Gemini-powered triage agent.
 *   - /tools   : tool endpoints the agent itself calls (labeling, search, etc.).
 *
 * This file intentionally does *only* wiring (env, middleware, routes, listen).
 * All business logic lives in the route modules so this entry point stays
 * trivial to read and test.
 */

// --- Environment bootstrap ---
// dotenv is loaded *before* any other import that might read process.env so
// downstream modules (DB client, Gemini client) see the resolved values.
import "dotenv/config";

// --- Third-party imports ---
import express, { type Express, type Request, type Response } from "express";
import cors from "cors";

// --- Route module imports ---
// Each router is mounted under its own prefix below. Splitting the routes into
// dedicated modules keeps this file small and lets each feature own its own
// validation, error handling, and tests.
import emailsRouter from "./routes/emails";
import agentRouter from "./routes/agent";
import toolsRouter from "./routes/tools";

/**
 * Build and configure the Express application.
 *
 * Pulled out of the listen() call so that integration tests can import the
 * configured app without starting a real HTTP server.
 *
 * @returns A fully wired Express app with middleware and routes mounted.
 */
function createApp(): Express {
  const app = express();

  // --- Global middleware ---
  // cors() with default options allows the Vite dev server (a different
  // origin/port) to call this API during local development. Tighten this
  // in production by passing an explicit `origin` option.
  app.use(cors());

  // express.json() parses incoming JSON bodies. Required for the agent and
  // tool routes, which all accept JSON payloads.
  app.use(express.json());

  // --- Health check ---
  // A tiny GET / route makes it obvious at a glance that the server is up,
  // which is handy when curl-ing locally or when a platform health probe runs.
  app.get("/", (_req: Request, res: Response) => {
    res.json({ status: "ok", service: "email-triage-agent" });
  });

  // --- Feature routes ---
  // All public endpoints live under the /api prefix. Each router defines its
  // own subpaths (e.g. emailsRouter handles /emails, /emails/:id, /uploads),
  // which keeps the URL contract obvious from this file alone.
  app.use("/api", emailsRouter);
  app.use("/api", agentRouter);
  app.use("/api", toolsRouter);

  return app;
}

/**
 * Start the HTTP server on the configured port.
 *
 * Reads PORT from the environment so the same binary can run locally (3001)
 * and in a hosted environment (where the platform injects PORT).
 *
 * @returns void — the server runs until the process is killed.
 */
function startServer(): void {
  const app = createApp();

  // process.env.PORT is always a string | undefined; coerce to number and
  // fall back to 3001 when unset. parseInt with base 10 is explicit so we
  // don't accidentally pick up octal or hex interpretations.
  const port = parseInt(process.env.PORT ?? "3001", 10);

  app.listen(port, () => {
    // Log the literal port the user expects to see in the console so the
    // dev-loop feedback ("did it start?") is unambiguous.
    console.log(`Server running on port ${port}`);
  });
}

// Only auto-start when this file is the entry point. Importing it from a test
// file (e.g. supertest) will call createApp() directly without binding a port.
if (require.main === module) {
  startServer();
}

export { createApp };
