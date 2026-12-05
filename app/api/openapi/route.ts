import { NextResponse } from "next/server";
import { z } from "zod";
import { ENDPOINTS, PRICES, RESEARCH_MAX_PRICE, toTinybars } from "@/lib/pricing";
import { CHAINS, apiPath } from "@/lib/chains";
import { ADVERTISED, facilitatorUrlFor } from "@/lib/chain-guard";
import { SearchQuery, FetchBody, AgentBody, ResearchBody, BrowserBody, DatasetBody } from "@/lib/schemas";

export const dynamic = "force-static";

const BODIES: Record<string, z.ZodType> = {
  fetch: FetchBody, agent: AgentBody, "agent-sse": AgentBody, research: ResearchBody, browser: BrowserBody, datasets: DatasetBody,
};

export function GET() {
  const paths: Record<string, unknown> = {};
  // One path per endpoint per chain: the URL decides the asset, so each has a single x-x402.
  let chain: (typeof ADVERTISED)[number] = ADVERTISED[0];
  // Hedera offers USDC then HBAR (tinybars at a fixed rate); its `extra.feePayer` is filled in
  // from the facilitator's /supported at request time, so it is not listed here.
  const x402For = (product: keyof typeof PRICES) => {
    const c = CHAINS[chain];
    const base = { scheme: "exact", network: chain, facilitator: facilitatorUrlFor(chain) };
    return c.kind === "hedera"
      ? [
          { ...base, asset: c.asset.address, amount: PRICES[product] },
          ...c.altAssets.map((a) => ({ ...base, asset: a.address, amount: toTinybars(PRICES[product]) })),
        ]
      : [{ ...base, asset: c.asset.address, amount: PRICES[product], extra: c.asset.extra }];
  };
  for (const n of ADVERTISED) {
   chain = n;
   for (const e of ENDPOINTS) {
    const op: Record<string, unknown> = {
      // Per chain, so it must carry the chain: operationId is unique across the whole document,
      // and the same endpoint now appears once per chain.
      operationId: `${e.id.replace(/-(\w)/g, (_, c) => c.toUpperCase())}_${CHAINS[n].slug}`,
      summary: e.title,
      description: `${e.description}. Price: ${PRICES[e.product]} base units${e.product === "datasets" ? " per target_rows" : ""}${e.product === "research" ? ` (${RESEARCH_MAX_PRICE} for mode "max")` : ""}, paid via x402. Backed by TinyFish.`,
      "x-x402": x402For(e.product),
      security: [{ x402: [] }],
      responses: {
        "200": { description: "Success. PAYMENT-RESPONSE header carries the settlement receipt.", content: { [e.stream ? "text/event-stream" : "application/json"]: {} } },
        "400": { description: "Invalid input (not charged)" },
        "402": { description: "Payment required. PAYMENT-REQUIRED header holds base64 JSON requirements." },
        "429": { description: "Rate limited" },
        "502": { description: "Upstream failure (not charged)" },
        "503": { description: "Upstream capacity unavailable (not charged)" },
      },
    };
    if (e.method === "GET") {
      const js = z.toJSONSchema(SearchQuery, { io: "input" }) as { properties: Record<string, object>; required?: string[] };
      op.parameters = Object.entries(js.properties).map(([name, schema]) => ({ name, in: "query", required: js.required?.includes(name), schema }));
    } else {
      op.requestBody = { required: true, content: { "application/json": { schema: z.toJSONSchema(BODIES[e.id], { io: "input" }) } } };
    }
    paths[apiPath(n, e.path)] = { [e.method.toLowerCase()]: op };
   }
  }
  // Free follow-up endpoints for resources created by a paid call.
  const free = (summary: string, sse = false) => ({
    summary,
    parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
    responses: { "200": { description: "OK", content: { [sse ? "text/event-stream" : "application/json"]: {} } } },
  });
  for (const n of ADVERTISED) {
    paths[apiPath(n, "/v1/research/{id}")] = { get: free("Get research run (free)") };
    paths[apiPath(n, "/v1/research/{id}/events")] = { get: free("Follow research progress (free, SSE)", true) };
    paths[apiPath(n, "/v1/datasets/{id}")] = { get: free("Get dataset status (free)") };
    paths[apiPath(n, "/v1/datasets/{id}/rows")] = { get: free("Get dataset rows (free); ?after=cursor") };
    paths[apiPath(n, "/v1/datasets/{id}/events")] = { get: free("Follow dataset fill (free, SSE); ?run=runId", true) };
    paths[apiPath(n, "/v1/browser/{id}")] = { delete: { ...free("End browser session early (free)"), responses: { "204": { description: "Ended" } } } };
  }
  return NextResponse.json({
    openapi: "3.1.0",
    info: { title: "tinyx402 API", version: "1.0.0", description: `Web agent APIs paid per request with x402. Endpoints are per chain (/api/<chain>/v1/…) on ${ADVERTISED.map((n) => CHAINS[n].label).join(" or ")}, so each path quotes exactly one asset. No API keys.` },
    servers: [{ url: process.env.NEXT_PUBLIC_SITE_URL || "http://localhost:3000" }],
    components: {
      securitySchemes: {
        x402: { type: "apiKey", in: "header", name: "PAYMENT-SIGNATURE", description: "x402 v2 payment payload (base64). Obtain requirements from the 402 response." },
      },
    },
    paths,
  });
}
