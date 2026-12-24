import "server-only";
/**
 * x402 v2 payment middleware for every /api/v1 route. Nothing here moves money directly:
 *   1. unpaid request      -> withX402 replies 402 + PAYMENT-REQUIRED (built by paid())
 *   2. client signs off-chain (EVM: EIP-3009 TransferWithAuthorization; Hedera: a TransferTransaction
 *      naming the facilitator as fee payer), retries with PAYMENT-SIGNATURE
 *   3. facilitator /verify -> the HTTPFacilitatorClient for that payment's chain (see below)
 *   4. handler runs        -> TinyFish call
 *   5. facilitator /settle -> only when the handler returned status < 400; facilitator pays gas
 *   6. receipt             -> PAYMENT-RESPONSE header (or final `payment` SSE event in paidStream)
 * Per-route withX402 rather than a proxy.ts paymentProxy: paymentProxy settles failed responses
 * too, and can't price from the request body (research/datasets) or stream (agent SSE).
 */
import { NextRequest, NextResponse } from "next/server";
import { withX402, NextAdapter, x402ResourceServer } from "@x402/next";
import { HTTPFacilitatorClient, x402HTTPResourceServer, type RouteConfig, type HTTPRequestContext } from "@x402/core/server";
import { decodePaymentResponseHeader, decodePaymentSignatureHeader } from "@x402/core/http";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { ExactHederaScheme } from "@x402/hedera/exact/server";
import { bazaarResourceServerExtension, declareDiscoveryExtension } from "@x402/extensions/bazaar";
import { z } from "zod";
import { CHAINS, type Network } from "./chains";
import { ADVERTISED, facilitatorUrlFor, payToFor, resolveChain, type ChainCtx, type RouteCtx } from "./chain-guard";
import { PRICES, quote, toTinybars, type Product } from "./pricing";

import { rateLimit } from "./ratelimit";
import { recordRun } from "./db";
import { sseResponse, type Emit } from "./sse";
import { issues, SearchQuery, FetchBody, AgentBody, ResearchBody, DatasetBody, BrowserBody } from "./schemas";
import { DEFAULTS, buildRequest, type Id } from "./playground";
import { upstreamFailure, UpstreamError } from "./tinyfish";
import { apifyAdmit, onApify } from "./apify";

// Only a real public URL: a localhost icon in a Bazaar listing is worse than none.
const SITE = process.env.NEXT_PUBLIC_SITE_URL;

// One client per distinct URL (selftest checks every advertised network is served by one).
export const facilitators = new Map(
  [...new Set(ADVERTISED.map(facilitatorUrlFor))].map((url) => [url, new HTTPFacilitatorClient({ url })]),
);

// One resource server PER CHAIN, each knowing only its own facilitator. A shared one re-fetched
// every facilitator's /supported (one after another) on each route's first initialize(), and
// cleared the map while doing it: a slow or down Hedera facilitator stalled and broke EVM routes.
const servers = new Map(
  ADVERTISED.map((n) => [
    n,
    new x402ResourceServer([facilitators.get(facilitatorUrlFor(n))!])
      .register(n, CHAINS[n].kind === "hedera" ? new ExactHederaScheme() : new ExactEvmScheme())
      .registerExtension(bazaarResourceServerExtension), // Bazaar discovery: method + route enrichment
  ]),
);
const serverFor = (n: Network) => servers.get(n)!;

const SCHEMAS: Record<Id, z.ZodType> = {
  search: SearchQuery, fetch: FetchBody, agent: AgentBody, "agent-sse": AgentBody, research: ResearchBody, datasets: DatasetBody, browser: BrowserBody,
};
const OUTPUTS: Record<Id, unknown> = {
  search: { results: [{ title: "x402", url: "https://www.x402.org", snippet: "…" }] },
  fetch: { results: [{ url: "https://www.tinyfish.ai/", text: "# TinyFish …" }] },
  agent: { run_id: "run_…", status: "COMPLETED", result: { stories: [{ title: "…", url: "…" }] } },
  "agent-sse": { events: ["started", "progress", "complete {result}", "payment {transaction}", "done"] },
  research: { id: "res_…", status: "running", events: "/api/<chain>/v1/research/res_…/events (free)" },
  datasets: { id: "ds_…", status: "running", rows: "/api/<chain>/v1/datasets/ds_…/rows (free)" },
  browser: { session_id: "…", cdp_url: "wss://…", base_url: "https://…" },
};
const TAGS: Record<Id, string[]> = {
  search: ["search", "web"], fetch: ["scrape", "web"], agent: ["agent", "browser"], "agent-sse": ["agent", "browser", "sse"],
  research: ["research", "web"], datasets: ["data", "web"], browser: ["browser", "cdp"],
};

/** Bazaar docs for an endpoint: input example from the playground defaults, schema from zod. */
export function discovery(id: Id) {
  const built = buildRequest(id, DEFAULTS[id]);
  if ("error" in built) throw new Error(`playground defaults for ${id}: ${built.error}`);
  const inputSchema = z.toJSONSchema(SCHEMAS[id], { io: "input" }) as Record<string, unknown>;
  delete inputSchema.$schema;
  const output = { example: OUTPUTS[id] };
  return id === "search"
    ? declareDiscoveryExtension({ input: Object.fromEntries(new URL(built.url, "http://x").searchParams), inputSchema, output })
    : declareDiscoveryExtension({ bodyType: "json", input: built.body, inputSchema, output });
}

const DYNAMIC: Product[] = ["research", "datasets"];

/** @x402/core exports RouteConfig but not the option type inside it. */
type PaymentOption = Extract<RouteConfig["accepts"], unknown[]>[number];

/**
 * Route config for one product on ONE chain. The chain comes from the URL (/api/arc/v1/...), so a
 * caller can never be surprised by which chain it must pay on.
 *
 * EVM: one asset, and `extra` (the EIP-712 domain) must come from the registry: Whitechain USDT
 * signs under version "1", Arc USDC under "2", and a shared literal makes one chain unverifiable.
 * Hedera: USDC first, then HBAR at a fixed rate; no `extra` — the resource server fills in
 * `extra.feePayer` from the facilitator's /supported.
 */
export function paid(product: Product, description: string, network: Network, stream = false): RouteConfig {
  const id: Id = stream ? "agent-sse" : product;
  const payTo = payToFor(network); // throws if this chain's pay-to is unset or malformed
  const c = CHAINS[network];
  // research mode / dataset row count change the price; quoted from the request body
  const usd = DYNAMIC.includes(product)
    ? async (ctx: HTTPRequestContext) => quote(product, await ctx.adapter.getBody?.())
    : async (_ctx: HTTPRequestContext) => PRICES[product];
  const option = (price: PaymentOption["price"]): PaymentOption => ({ scheme: "exact", network, payTo, price, maxTimeoutSeconds: 300 });

  const accepts: PaymentOption[] =
    c.kind === "hedera"
      ? [
          option(async (ctx) => ({ asset: c.asset.address, amount: await usd(ctx) })),
          ...c.altAssets.map((a) => option(async (ctx) => ({ asset: a.address, amount: toTinybars(await usd(ctx)) }))),
        ]
      : [
          option(
            DYNAMIC.includes(product)
              ? async (ctx) => ({ asset: c.asset.address, amount: await usd(ctx), extra: c.asset.extra })
              : { asset: c.asset.address, amount: PRICES[product], extra: c.asset.extra },
          ),
        ];
  return {
    accepts: accepts.length === 1 ? accepts[0] : accepts,
    description,
    mimeType: stream ? "text/event-stream" : "application/json",
    serviceName: "tinyx402",
    ...(SITE && { iconUrl: `${SITE}/icon.svg` }),
    tags: TAGS[id],
    extensions: discovery(id),
  };
}

type Handler = (req: NextRequest, chain: ChainCtx) => Promise<NextResponse>;
/** What Next hands a route export: (request, { params }). */
type RouteHandler = (req: NextRequest, ctx: RouteCtx) => Promise<NextResponse>;

async function readInput(req: NextRequest) {
  if (req.method === "GET") return Object.fromEntries(req.nextUrl.searchParams);
  return req.clone().json().catch(() => null);
}

/** withX402 (settles only on status < 400) + rate limit + run log. On Apify Standby: PPE instead. */
export function paidRoute(product: Product, description: string, handler: Handler): RouteHandler {
  // Memoised per chain, not per module: the route config now differs by chain, so one cached
  // wrapper would serve every chain the first caller's quote.
  const wrapped = new Map<Network, (req: NextRequest) => Promise<NextResponse>>();
  return async (req, ctx) => {
    const limited = rateLimit(req);
    if (limited) return limited;
    const chain = await resolveChain(ctx);
    if (chain instanceof NextResponse) return chain;
    if (onApify()) return apifyRoute(product, req, chain, handler);
    let w = wrapped.get(chain.network);
    if (!w) {
      w = withX402((r: NextRequest) => handler(r, chain), paid(product, description, chain.network), serverFor(chain.network));
      wrapped.set(chain.network, w);
    }
    const started = Date.now();
    const input = await readInput(req);
    const res = await w(req);
    const header = res.headers.get("payment-response");
    if (header) {
      const settle = safeDecode(header);
      const output = await res.clone().json().catch(() => null);
      // What was actually paid (Hedera: USDC or HBAR), from the payment the facilitator just settled.
      const accepted = paidWith(req);
      recordRun({
        endpoint: req.nextUrl.pathname,
        amount: accepted?.amount ?? quote(product, input),
        asset: accepted?.asset,
        payer: settle?.payer,
        txHash: settle?.transaction,
        // Fall back to the URL's chain, never a placeholder: an unrecognised value is remapped to
        // the legacy chain downstream, which would show an Arc payment as Whitechain USDT.
        network: settle?.network ?? chain.network,
        status: res.status,
        input,
        output,
        durationMs: Date.now() - started,
      });
    }
    return res;
  };
}

/**
 * Apify Standby: no x402. Check the call can be paid for, run the handler and, on success
 * (status < 400), charge the matching PPE event before the response leaves. A failed charge
 * withholds the result, the same way a failed x402 settlement does.
 */
async function apifyRoute(product: Product, req: NextRequest, chain: ChainCtx, handler: Handler) {
  const input = await readInput(req);
  const admission = await apifyAdmit(req, product, input);
  if (admission.refused) return apifyRefused(admission.refused);
  let res: NextResponse;
  try {
    res = await handler(req, chain);
  } catch (e) {
    admission.release();
    throw e;
  }
  if (res.status >= 400) {
    admission.release();
    return res;
  }
  try {
    await admission.charge();
  } catch (e) {
    console.error(e);
    return NextResponse.json({ error: "charge_failed", message: "Apify could not charge this call", charged: false }, { status: 402 });
  }
  return res;
}

const apifyRefused = ({ status, error, message }: { status: number; error: string; message: string }) =>
  NextResponse.json({ error, message, charged: false }, { status });

function paidWith(req: NextRequest) {
  const h = req.headers.get("payment-signature") || req.headers.get("x-payment");
  try {
    return h ? decodePaymentSignatureHeader(h).accepted : undefined;
  } catch {
    return undefined;
  }
}

function safeDecode(h: string) {
  try {
    return decodePaymentResponseHeader(h);
  } catch {
    return null;
  }
}

/**
 * Streaming variant. withX402 buffers the body before settling, which defeats SSE,
 * so: verify payment, open the upstream stream (upstream 4xx/5xx -> JSON error, not charged),
 * relay events, settle only if relay() says the run succeeded. The receipt is sent as a
 * final `payment` event because headers are already gone.
 */
export function paidStream<T>(
  product: Product,
  description: string,
  schema: z.ZodType<T>,
  open: (input: T, signal: AbortSignal) => Promise<Response>,
  relay: (upstream: Response, emit: Emit) => Promise<unknown>, // throws if the run failed
): RouteHandler {
  // One server + initialize() promise per chain, for the same reason paidRoute memoises per chain.
  const servers = new Map<Network, { http: x402HTTPResourceServer; ready: Promise<void> | null }>();
  return async (req, routeCtx) => {
    const limited = rateLimit(req);
    if (limited) return limited;
    const chain = await resolveChain(routeCtx);
    if (chain instanceof NextResponse) return chain;
    if (onApify()) return apifyStream(product, req, schema, open, relay);
    let entry = servers.get(chain.network);
    if (!entry) {
      entry = { http: new x402HTTPResourceServer(serverFor(chain.network), paid(product, description, chain.network, true)), ready: null };
      servers.set(chain.network, entry);
    }
    const http = entry.http;
    entry.ready ??= http.initialize().catch((e) => {
      entry!.ready = null;
      throw e;
    });
    await entry.ready;

    const adapter = new NextAdapter(req);
    const ctx = {
      adapter,
      path: req.nextUrl.pathname,
      method: req.method,
      paymentHeader: adapter.getHeader("payment-signature") || adapter.getHeader("x-payment"),
    };
    const result = await http.processHTTPRequest(ctx);
    if (result.type === "payment-error") {
      const r = result.response;
      return NextResponse.json(r.body ?? {}, { status: r.status, headers: r.headers });
    }
    if (result.type !== "payment-verified") {
      return NextResponse.json({ error: "payment_required" }, { status: 402 });
    }
    const cancel = (status: number) => result.cancellationDispatcher.cancel({ reason: "handler_failed", responseStatus: status });

    const parsed = schema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) {
      await cancel(400);
      return badRequest("Invalid body", issues(parsed.error));
    }
    const input = parsed.data;

    const abort = new AbortController();
    let upstream: Response;
    try {
      upstream = await open(input, abort.signal);
      if (!upstream.ok || !upstream.body) {
        throw new UpstreamError(upstream.status, await upstream.json().catch(() => null));
      }
    } catch (e) {
      const res = upstreamFailure(e);
      await cancel(res.status);
      return res;
    }

    const started = Date.now();
    return sseResponse(async (emit, signal) => {
      signal.addEventListener("abort", () => abort.abort());
      let output: unknown;
      try {
        output = await relay(upstream, emit);
      } catch (error) {
        await result.cancellationDispatcher.cancel({ reason: "handler_threw", error });
        emit("error", { error: "run_failed", message: (error as Error).message, charged: false });
        return;
      }
      const settle = await http!.processSettlement(
        result.paymentPayload,
        result.paymentRequirements,
        result.declaredExtensions,
        { request: ctx },
      );
      const paymentResponse = settle.success ? settle.headers["PAYMENT-RESPONSE"] ?? settle.headers["payment-response"] : undefined;
      // COMPLETE carries the result: emit only after settlement so a failed settle can't leak it.
      if (settle.success) emit("complete", output);
      else emit("error", { error: "settlement_failed", message: settle.errorReason, charged: false });
      emit("payment", {
        success: settle.success,
        transaction: settle.transaction,
        payer: settle.payer,
        network: settle.network,
        errorReason: settle.errorReason,
        paymentResponse,
      });
      if (settle.success) {
        recordRun({
          endpoint: req.nextUrl.pathname,
          // What was actually paid: on Hedera that may be HBAR (tinybars), not USDC.
          amount: result.paymentRequirements.amount,
          asset: result.paymentRequirements.asset,
          payer: settle.payer,
          txHash: settle.transaction,
          network: settle.network,
          status: 200,
          input,
          output,
          durationMs: Date.now() - started,
        });
      }
      emit("done", { ok: settle.success });
    });
  };
}

/** Apify variant of paidStream: no x402; charge agent-run after COMPLETE/COMPLETED, then emit result. */
async function apifyStream<T>(
  product: Product,
  req: NextRequest,
  schema: z.ZodType<T>,
  open: (input: T, signal: AbortSignal) => Promise<Response>,
  relay: (upstream: Response, emit: Emit) => Promise<unknown>,
) {
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return badRequest("Invalid body", issues(parsed.error));
  const admission = await apifyAdmit(req, product, parsed.data);
  if (admission.refused) return apifyRefused(admission.refused);
  const abort = new AbortController();
  let upstream: Response;
  try {
    upstream = await open(parsed.data, abort.signal);
    if (!upstream.ok || !upstream.body) throw new UpstreamError(upstream.status, await upstream.json().catch(() => null));
  } catch (e) {
    admission.release();
    return upstreamFailure(e);
  }
  return sseResponse(async (emit, signal) => {
    signal.addEventListener("abort", () => abort.abort());
    let output: unknown;
    try {
      output = await relay(upstream, emit);
    } catch (error) {
      admission.release();
      emit("error", { error: "run_failed", message: (error as Error).message, charged: false });
      return;
    }
    try {
      await admission.charge();
    } catch (e) {
      console.error(e);
      emit("error", { error: "charge_failed", message: "Apify could not charge this run", charged: false });
      return;
    }
    emit("complete", output);
    emit("payment", { provider: "apify", eventName: admission.eventName, success: true });
    emit("done", { ok: true });
  });
}

export function badRequest(message: string, details?: unknown) {
  return NextResponse.json({ error: "invalid_request", message, details }, { status: 400 });
}
