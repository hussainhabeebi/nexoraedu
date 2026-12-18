/**
 * Cloudflare Worker entry: nexoraed.com.
 *  - Static assets (the built React app) are served by Workers Static Assets (wrangler.jsonc `assets`).
 *  - /api/* and /health run the Express API (Node.js compatibility, `httpServerHandler`).
 *  - Cron Triggers run the scheduled jobs (wrangler.jsonc `triggers.crons`).
 * Bindings: DB (D1), FILES (R2), ASSETS. Configuration comes from vars and secrets (process.env).
 */
import { httpServerHandler } from 'cloudflare:node';
import { env, waitUntil } from 'cloudflare:workers';
import { createApp } from './app';
import { initDb } from './lib/prisma';
import { initFiles } from './lib/files';
import { preflightProblems } from './preflight';
import { runScheduled } from './jobs/scheduler';
import { setBackgroundRunner } from './lib/background';

type Env = { DB: any; FILES: any; ASSETS: { fetch: (r: Request) => Promise<Response> } };

initDb((env as unknown as Env).DB);
initFiles((env as unknown as Env).FILES);
setBackgroundRunner((p) => waitUntil(p));

const PORT = 8080;
createApp().listen(PORT);
const api = httpServerHandler({ port: PORT }) as { fetch: (req: Request, env: unknown, ctx: unknown) => Promise<Response> };

/** Checked once per Worker instance: a misconfigured environment answers 503 instead of serving. */
let preflight: Promise<string[]> | undefined;

/** Configuration problems (empty = OK). Re-checked after a failure, e.g. once a missing secret is added. */
async function configProblems(): Promise<string[]> {
  preflight ??= preflightProblems().catch((e) => [`Startup check failed: ${e?.message ?? e}`]);
  const problems = await preflight;
  if (problems.length) {
    preflight = undefined;
    console.error(`Refusing to serve:\n - ${problems.join('\n - ')}`);
  }
  return problems;
}

export default {
  async fetch(request: Request, workerEnv: Env, ctx: ExecutionContext): Promise<Response> {
    if ((await configProblems()).length)
      return Response.json({ error: { code: 'NOT_CONFIGURED', message: 'The service is not configured correctly. The administrator has been notified in the logs.' } }, { status: 503 });
    try {
      return await api.fetch(request, workerEnv, ctx);
    } catch (e: any) {
      // Without this, Cloudflare answers with its HTML error page and the app shows "Unexpected token '<'".
      const ref = crypto.randomUUID();
      console.error(`Unhandled error ${ref} on ${request.method} ${new URL(request.url).pathname}:`, e?.stack ?? e);
      return Response.json({ error: { code: 'INTERNAL', message: 'Something went wrong on the server. Please try again.', ref } }, { status: 500 });
    }
  },

  async scheduled(controller: ScheduledController, _env: Env, ctx: ExecutionContext) {
    // Same guard as requests: no jobs run on a misconfigured environment.
    ctx.waitUntil(configProblems().then((p) => (p.length ? undefined : runScheduled(controller.cron, new Date(controller.scheduledTime)))));
  },
};
