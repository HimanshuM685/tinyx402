# Graph Report - tinyx402  (2026-11-24)

## Corpus Check
- 82 files · ~31,192 words
- Verdict: corpus is large enough that graph structure adds value.
- Unclassified: 5 file(s) not represented in the graph (top: (none) 2, .example 1, .ico 1)

## Summary
- 484 nodes · 1153 edges · 22 communities (15 shown, 7 thin omitted)
- Extraction: 98% EXTRACTED · 2% INFERRED · 0% AMBIGUOUS · INFERRED: 18 edges (avg confidence: 0.86)
- Token cost: 0 input · 0 output

## Graph Freshness
- Built from commit: `e293d4df`
- Run `git rev-parse HEAD` and compare to check if the graph is stale.
- Run `graphify update .` after code changes (no API cost).

## Community Hubs (Navigation)
- Dashboard Views & UI
- Discovery & Legacy Routing
- header.tsx
- scripts
- Auth & Wallet Persistence
- next
- Architecture & x402 Specs
- dependencies
- sidebar.tsx
- package.json
- TypeScript Configuration
- next.config.ts
- x402.ts
- devDependencies
- @rainbow-me/rainbowkit
- react-dom@19.3.0
- eslint.config.mjs
- Next.js Agent Guidelines
- remark-gfm@^4.0.1
- @x402/extensions
- @x402/paywall@2.30.0

## God Nodes (most connected - your core abstractions)
1. `next` - 35 edges
2. `Playground()` - 25 edges
3. `apiPath()` - 25 edges
4. `upstreamFailure()` - 19 edges
5. `main()` - 17 edges
6. `CHAINS` - 16 edges
7. `compilerOptions` - 16 edges
8. `requireChain()` - 15 edges
9. `issues()` - 15 edges
10. `Quick Start Guide` - 15 edges

## Surprising Connections (you probably didn't know these)
- `tinyx402 Project Overview` --conceptually_related_to--> `Quick Start Guide`  [INFERRED]
  README.md → app/docs/page.mdx
- `Dashboard()` --calls--> `useMounted()`  [EXTRACTED]
  app/dashboard/dashboard.tsx → components/header.tsx
- `Dashboard()` --calls--> `formatAmount()`  [EXTRACTED]
  app/dashboard/dashboard.tsx → lib/chains.ts
- `describe()` --calls--> `formatAmount()`  [EXTRACTED]
  app/playground/playground.tsx → lib/chains.ts
- `Playground()` --calls--> `CopyButton()`  [EXTRACTED]
  app/playground/playground.tsx → components/copy-button.tsx

## Import Cycles
- None detected.

## Hyperedges (group relationships)
- **Multi-Chain Settlement & Facilitator Architecture** — app_docs_networks_page_facilitators, app_docs_networks_page_arc_testnet, app_docs_networks_page_whitechain_sepolia, app_docs_authentication_page_single_use_authorization [EXTRACTED 1.00]
- **tinyx402 Web API Capabilities Suite** — app_docs_api_search_page_search_endpoint, app_docs_api_fetch_page_fetch_endpoint, app_docs_api_agent_page_agent_run_endpoint, app_docs_api_research_page_research_endpoint, app_docs_api_browser_page_browser_session_endpoint [EXTRACTED 1.00]
- **Client Spend and Security Controls** — app_docs_authentication_page_spend_controls, app_docs_authentication_page_single_use_authorization, app_docs_page_settlement_on_success [INFERRED 0.95]

## Communities (22 total, 7 thin omitted)

### Community 0 - "Dashboard Views & UI"
Cohesion: 0.09
Nodes (43): Dashboard(), Row, ServerRun, Stat(), metadata, Page(), metadata, Page() (+35 more)

### Community 1 - "Discovery & Legacy Routing"
Cohesion: 0.05
Nodes (59): GET(), DELETE, GET, gone(), POST, runtime, dynamic, GET() (+51 more)

### Community 2 - "header.tsx"
Cohesion: 0.17
Nodes (16): metadata, mono, RootLayout(), sans, AccountButton(), Header(), Logo(), NAV (+8 more)

### Community 3 - "scripts"
Cohesion: 0.20
Nodes (10): scripts, bazaar:register, build, db:push, dev, lint, pay, selftest (+2 more)

### Community 4 - "Auth & Wallet Persistence"
Cohesion: 0.08
Nodes (33): GET(), runtime, dynamic, GET(), runtime, POST(), runtime, auth (+25 more)

### Community 5 - "next"
Cohesion: 0.09
Nodes (48): maxDuration, POST, RunResult, runtime, DELETE(), runtime, maxDuration, POST (+40 more)

### Community 6 - "Architecture & x402 Specs"
Cohesion: 0.10
Nodes (24): Agent Run API (/api/v1/agent/run), Agent Run SSE API (/api/v1/agent/run-sse), Browser Session API (/api/v1/browser), Datasets API (/api/v1/datasets), TinySet Dataset Generation Engine, Fetch API (/api/v1/fetch), Research API (/api/v1/research), Search API (/api/v1/search) (+16 more)

### Community 7 - "dependencies"
Cohesion: 0.10
Nodes (20): dependencies, drizzle-orm@^0.45.4, @mdx-js/loader@^3.1.1, @mdx-js/react@^3.1.1, next@16.4.5, postgres@^4.1.0, server-only@^0.0.1, shiki@^4.6.0 (+12 more)

### Community 8 - "sidebar.tsx"
Cohesion: 0.53
Nodes (3): DocsLayout(), DocsSidebar(), DOCS_NAV

### Community 9 - "package.json"
Cohesion: 0.15
Nodes (12): @tanstack/react-query@5, @x402/core@2.30.0, @x402/evm@2.30.0, @x402/fetch@2.30.0, name, packageManager, private, version (+4 more)

### Community 10 - "TypeScript Configuration"
Cohesion: 0.11
Nodes (18): compilerOptions, allowJs, esModuleInterop, incremental, isolatedModules, jsx, lib, module (+10 more)

### Community 11 - "next.config.ts"
Cohesion: 0.40
Nodes (4): nextConfig, withMDX, @next/mdx@^16.4.5, @next/mdx

### Community 12 - "x402.ts"
Cohesion: 0.05
Nodes (56): maxDuration, POST, runtime, BODIES, dynamic, AgentEvent, agentPayload(), relayAgent() (+48 more)

### Community 13 - "devDependencies"
Cohesion: 0.11
Nodes (17): devDependencies, drizzle-kit@^0.31.11, tailwindcss@^4, @tailwindcss/turbopack@^4, tsx@^4.23.15, @types/node@^20, @types/react@^19, @types/react-dom@^19 (+9 more)

### Community 16 - "eslint.config.mjs"
Cohesion: 0.33
Nodes (5): eslintConfig, eslint@^9, eslint-config-next@16.4.5, eslint, eslint-config-next

## Knowledge Gaps
- **5 isolated node(s):** `Next.js Agent Guidelines`, `TinySet Dataset Generation Engine`, `x402 HTTP Headers Standard`, `tinyx402 CLI Pay Tool (pnpm pay)`, `tinyx402 Project Overview`
  These have ≤1 connection - possible missing edges or undocumented components. (Counts symbols only; 160 node(s) total have ≤1 connection when file, concept and rationale nodes are included.)
- **7 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `next` connect `next` to `Dashboard Views & UI`, `Discovery & Legacy Routing`, `header.tsx`, `Auth & Wallet Persistence`, `dependencies`, `sidebar.tsx`, `package.json`, `next.config.ts`, `x402.ts`?**
  _High betweenness centrality (0.210) - this node is a cross-community bridge._
- **What connects `Next.js Agent Guidelines`, `TinySet Dataset Generation Engine`, `x402 HTTP Headers Standard` to the rest of the system?**
  _5 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `Dashboard Views & UI` be split into smaller, more focused modules?**
  _Cohesion score 0.08784313725490196 - nodes in this community are weakly interconnected._
- **Why does `dependencies` connect `dependencies` to `Discovery & Legacy Routing`, `header.tsx`, `Auth & Wallet Persistence`, `package.json`, `next.config.ts`, `x402.ts`, `@rainbow-me/rainbowkit`, `react-dom@19.3.0`, `remark-gfm@^4.0.1`, `@x402/extensions`, `@x402/paywall@2.30.0`?**
  _High betweenness centrality (0.038) - this node is a cross-community bridge._
- **Should `Discovery & Legacy Routing` be split into smaller, more focused modules?**
  _Cohesion score 0.05 - nodes in this community are weakly interconnected._
- **Why does `scripts` connect `scripts` to `package.json`?**
  _High betweenness centrality (0.032) - this node is a cross-community bridge._
- **Should `Auth & Wallet Persistence` be split into smaller, more focused modules?**
  _Cohesion score 0.07777777777777778 - nodes in this community are weakly interconnected._