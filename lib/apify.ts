import "server-only";
import { randomUUID } from "node:crypto";
import { DATASET_DEFAULT_ROWS, DATASET_MAX_ROWS, type Product } from "./pricing";

/** Minimal request shape for charging (NextRequest, Request, or a test double). */
type ChargeRequest = { headers: { get(name: string): string | null } };

/**
 * Apify Standby (Server Actor) pay-per-event billing.
 *
 * When `APIFY_IS_AT_HOME=1`, callers are already authenticated Apify users, so the x402 paywall is
 * skipped and each successful call is charged as a custom PPE event instead. Non-Apify deploys
 * (Vercel, local) never set that env and keep normal x402 behavior.
 *
 * Event names must match Apify Console → Publishing → Monetization. Charge via the run charge API
 * (not the full `apify` SDK) so multi-tenant Standby can pass `requestId` from `X-Actor-Request-ID`.
 *
 * Read lazily (functions, not module constants) so selftest can toggle the environment.
 */

/** True only inside an Apify Actor container. */
export const onApify = () => process.env.APIFY_IS_AT_HOME === "1";

/**
 * Research costs the operator $2 (deep) / $3 (max) on TinyFish after free daily runs — above any
 * sensible default PPE price. Off on Apify unless the operator opts in and configures Console events.
 */
export const apifyResearchEnabled = () => process.env.APIFY_ENABLE_RESEARCH === "1";

/** TinyFish bills per agent step and reports no step count, so a flat agent-run price assumes this cap. */
export const APIFY_AGENT_MAX_STEPS = 20;

/**
 * TinyFish bills browser sessions per minute ($0.002) and a session lives until it idles out, so on
 * Apify the inactivity timeout is capped to keep a flat browser-session price bounded.
 */
export const APIFY_BROWSER_MAX_IDLE_SECONDS = 300;

/**
 * Apify sets APIFY_USER_IS_PAYING=1 when the user who started the run is on a paid plan. Free-plan
 * users earn the developer nothing (Apify pays out only on paid plans) while TinyFish still bills
 * every call, so they get the products whose TinyFish cost is a fraction of a cent.
 * APIFY_ALLOW_FREE_PLAN=1 lifts the limit (for example for the owner's own test runs).
 */
export const apifyPayingUser = () => process.env.APIFY_USER_IS_PAYING === "1" || process.env.APIFY_ALLOW_FREE_PLAN === "1";
const FREE_PLAN_PRODUCTS: readonly Product[] = ["search", "fetch"];

/** Pay-per-event keys charged on successful responses (status < 400 / COMPLETED agent runs). */
export const APIFY_EVENTS = {
  search: "web-search",
  fetch: "web-fetch",
  browser: "browser-session",
  agent: "agent-run",
  datasets: "dataset-row",
  research: "research",
  "research-max": "research-max",
} as const;

export type ApifyEventName = (typeof APIFY_EVENTS)[keyof typeof APIFY_EVENTS];

/** Map a product (+ optional body) to the Console event name, or null if not sellable on Apify. */
export function apifyEventFor(product: Product, body?: unknown): ApifyEventName | null {
  if (product === "research") {
    if (!apifyResearchEnabled()) return null;
    const mode = (body as { mode?: string } | null)?.mode;
    return mode === "max" ? APIFY_EVENTS["research-max"] : APIFY_EVENTS.research;
  }
  return APIFY_EVENTS[product] ?? null;
}

/** Why this product can't be sold to this caller on Apify, or null when it can. */
export function apifyRefusal(
  product: Product,
  body?: unknown,
): { status: number; error: string; message: string } | null {
  if (product === "research" && !apifyResearchEnabled()) {
    return {
      status: 404,
      error: "not_available_on_apify",
      message:
        "Research is disabled on Apify Standby (TinyFish costs $2–$3/run). Set APIFY_ENABLE_RESEARCH=1 and configure research / research-max events in Console to enable.",
    };
  }
  if (!apifyEventFor(product, body)) {
    return { status: 404, error: "not_available_on_apify", message: `${product} is not offered on Apify.` };
  }
  if (!apifyPayingUser() && !FREE_PLAN_PRODUCTS.includes(product)) {
    return { status: 403, error: "paid_plan_required", message: `${product} needs a paid Apify plan. Search and fetch work on every plan.` };
  }
  return null;
}

/**
 * How many events a successful call is worth. Datasets charge once per `target_rows` (same unit
 * x402 prices); everything else is one event per request.
 */
export function apifyCount(product: Product, input?: unknown): number {
  if (product === "datasets") {
    const raw = (input as { target_rows?: number } | null)?.target_rows ?? DATASET_DEFAULT_ROWS;
    return Math.min(Math.max(Math.trunc(Number(raw)) || 1, 1), DATASET_MAX_ROWS);
  }
  return 1;
}

/**
 * Charge one custom event through Apify's run API. Prefer this over Actor.charge() so multi-tenant
 * Standby can attach `requestId`. Must run before the response finishes — the request id expires then.
 */
export async function apifyCharge(req: ChargeRequest, eventName: string, count = 1) {
  const runId = process.env.ACTOR_RUN_ID;
  const token = process.env.APIFY_TOKEN;
  if (!runId || !token) throw new Error("ACTOR_RUN_ID / APIFY_TOKEN not set");
  const requestId = req.headers.get("x-actor-request-id") ?? undefined;
  const base = process.env.APIFY_API_BASE_URL || "https://api.apify.com";
  const res = await fetch(`${base}/v2/actor-runs/${runId}/charge`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
      // One charge per request + event; retries with the same key are not double-counted.
      "idempotency-key": `${requestId ?? randomUUID()}:${eventName}:${count}`,
    },
    body: JSON.stringify({ eventName, count, ...(requestId && { requestId }) }),
    cache: "no-store",
  });
  if (!res.ok) {
    throw new Error(`Apify charge ${eventName}×${count} failed: HTTP ${res.status} ${await res.text().catch(() => "")}`);
  }
}

/** Platform readiness probe: answer early, never charge, never hit x402. */
export function isApifyReadinessProbe(req: ChargeRequest) {
  return Boolean(req.headers.get("x-apify-container-server-readiness-probe"));
}
