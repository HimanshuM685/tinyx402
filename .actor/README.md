## What does tinyx402 do?

**tinyx402** exposes [TinyFish](https://tinyfish.ai) web capabilities — **Search**, **Fetch**, **Agent**, **Datasets**, and remote **Browser** sessions — as an Apify **Server Actor** (Standby HTTP API). Call endpoints with your Apify token; successful requests are billed as **pay-per-event** charges. Failed responses (HTTP status ≥ 400) are never charged.

This is an always-on HTTP API, not a batch crawler. Prefer the Standby URL over the Console **Start** button.

## Why use tinyx402?

- One Apify token unlocks search, page extraction, browser agents, structured datasets, and CDP sessions
- Pay only for successful events — invalid input and upstream failures are free
- Platform extras: monitoring, scheduling of related workflows, API access, and Store discounts on higher tiers
- Machine-readable discovery via `/api/openapi` and `/llms.txt` for coding agents and MCP-style clients

## Endpoints

Paths keep a chain prefix (`/api/arc/…` or `/api/whitechain/…`) so the same OpenAPI/docs work across deployments. On Apify Standby, the prefix does **not** select a crypto payment rail — Apify PPE billing applies instead.

| Method | Path | Event charged |
| --- | --- | --- |
| `GET` | `/api/arc/v1/search` | `web-search` |
| `POST` | `/api/arc/v1/fetch` | `web-fetch` |
| `POST` | `/api/arc/v1/agent/run` | `agent-run` (on success only) |
| `POST` | `/api/arc/v1/agent/run-sse` | `agent-run` (on `COMPLETE`/`COMPLETED` only) |
| `POST` | `/api/arc/v1/datasets` | `dataset-row` × `target_rows` |
| `POST` | `/api/arc/v1/browser` | `browser-session` |

Free follow-ups after a paid create (same chain prefix):

- `GET /api/arc/v1/datasets/{id}`, `/rows`, `/events`
- `DELETE /api/arc/v1/browser/{id}`

**Research** (`/v1/research`) is disabled on Apify by default (TinyFish costs $2–$3/run). Operators can enable it with `APIFY_ENABLE_RESEARCH=1` and Console events `research` / `research-max`.

## How much does it cost?

Pay-per-event pricing (matches `.actor/pay_per_event.json` / Console Monetization):

| Event | Price (USD) | When charged |
| --- | --- | --- |
| `web-search` | $0.01 | One successful `/v1/search` |
| `web-fetch` | $0.015 | One successful `/v1/fetch` (up to 10 URLs) |
| `browser-session` | $0.15 | One successful `/v1/browser` |
| `agent-run` | $0.40 | One completed agent run (`/v1/agent/run` or `/run-sse`) |
| `dataset-row` | $0.15 | Per `target_rows` on `/v1/datasets` |
| `apify-actor-start` | $0.00005 | Platform default when a Standby run starts (per GB memory) |

Agent runs on Apify are capped at **20 steps** so the flat `agent-run` price stays bounded. Higher Apify subscription tiers may receive Store discounts — see the Actor **Pricing** tab.

- **Free Apify plan:** Search and Fetch only. Agent, Datasets and Browser answer `403 paid_plan_required`.
- **Maximum charge per run:** a call that costs more than what is left of your limit answers `402 spending_limit_reached` before it runs, so you are not charged. Datasets need room for `target_rows` × the row price.

## How to call the Standby API

1. Open the Actor in [Apify Console](https://console.apify.com) and copy the **Standby** / server URL (or use `https://tinyx402.apify.actor` after publication).
2. Create an [Apify API token](https://console.apify.com/settings/integrations).
3. Send HTTP requests with `Authorization: Bearer <APIFY_TOKEN>`.
4. Inspect `/api/openapi` and `/llms.txt` on the same host for discovery.

### curl

```bash
export APIFY_TOKEN="apify_api_…"
export STANDBY_URL="https://tinyx402.apify.actor"

# Web search ($0.01)
curl -sS -H "Authorization: Bearer $APIFY_TOKEN" \
  "$STANDBY_URL/api/arc/v1/search?query=x402+protocol"

# Web fetch ($0.015)
curl -sS -X POST -H "Authorization: Bearer $APIFY_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"urls":["https://docs.apify.com"],"format":"markdown"}' \
  "$STANDBY_URL/api/arc/v1/fetch"

# Browser agent ($0.40 on success)
curl -sS -X POST -H "Authorization: Bearer $APIFY_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"url":"https://news.ycombinator.com","goal":"Return the top 3 story titles"}' \
  "$STANDBY_URL/api/arc/v1/agent/run"

# Dataset job ($0.02 × target_rows)
curl -sS -X POST -H "Authorization: Bearer $APIFY_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"prompt":"Coffee shops in Oakland with a website","target_rows":5}' \
  "$STANDBY_URL/api/arc/v1/datasets"

# Remote browser session ($0.03)
curl -sS -X POST -H "Authorization: Bearer $APIFY_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"url":"https://example.com","timeout_seconds":120}' \
  "$STANDBY_URL/api/arc/v1/browser"
```

### TypeScript

```ts
const STANDBY_URL = process.env.STANDBY_URL ?? "https://tinyx402.apify.actor";
const token = process.env.APIFY_TOKEN!;

async function tinyx402(path: string, init?: RequestInit) {
  const res = await fetch(`${STANDBY_URL}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
  return res.json();
}

const search = await tinyx402("/api/arc/v1/search?query=apify+standby");
const page = await tinyx402("/api/arc/v1/fetch", {
  method: "POST",
  body: JSON.stringify({ urls: ["https://apify.com"], format: "markdown" }),
});
```

## Input

This Actor is Standby-first: the Console **Input** tab does not drive the HTTP API. See the input schema description and this README. Use the **Server** tab (OpenAPI) for the live surface.

## Output

Each request returns JSON (or SSE for `/agent/run-sse`) in the HTTP response. The default Apify dataset is unused. The run **Output** tab links to:

- Standby base URL (`{{run.containerUrl}}`)
- `/api/openapi`
- `/llms.txt`

## AI agent / MCP discovery

| Resource | URL |
| --- | --- |
| OpenAPI | `{STANDBY_URL}/api/openapi` |
| llms.txt | `{STANDBY_URL}/llms.txt` |
| Server tab | OpenAPI from `.actor/openapi.json` in Apify Console |

Point coding agents or MCP clients at those URLs (with Bearer auth for paid routes).

## FAQ

### Is scraping / automation with tinyx402 free?

No. You pay the event prices above, plus the small `apify-actor-start` charge when a Standby container starts. Invalid requests are not billed.

### Why is Research missing?

Research costs the operator $2–$3 per TinyFish run. It stays off unless the Actor owner sets `APIFY_ENABLE_RESEARCH=1` and configures matching Console events.

### Can I use x402 crypto payments on Apify?

On Apify (`APIFY_IS_AT_HOME=1`), the x402 paywall is bypassed and PPE applies. Non-Apify deploys (e.g. Vercel) still use x402.

### Where do I get help?

Use the Actor **Issues** tab on Apify Store, or the repository issues for `HimanshuM685/tinyx402`.
