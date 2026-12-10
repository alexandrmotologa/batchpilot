# `batchpilot`: Architecture, Engineering & Vercel Deployment Master Plan
> **Multi-Provider 50%-Off Batch LLM Orchestrator, SLA Spillover Queue Router & Partial-JSON AST Schema Repair Engine**  
> **Target Positioning:** Senior AI Engineer • GenAI Data Pipeline Architect • Production LLM FinOps Engineer  
> **Ecosystem Synergy:** Complements `cascadepilot` (sync chat routing) & `tokencircuit` (budget safety) by automating large-scale asynchronous GenAI batch jobs

---

## 1. Executive Summary & Strategic Positioning

### 1.1 The Cost & Reliability Crisis in High-Volume GenAI Workflows
Whenever engineering teams automate high-volume GenAI workloads (classifying 500,000 support tickets, enriching 100,000 B2B CRM accounts, extracting structured line items from 250,000 PDFs, or generating product catalogs), naive synchronous API loops break down:
1. **2x Token Overpayment**: Calling synchronous `/v1/chat/completions` for offline/semi-async pipelines wastes the **50% Batch API discount** offered natively by OpenAI Batch, Anthropic Message Batches, and Google Gemini Batch APIs.
2. **Batch SLA Unpredictability**: Provider Batch APIs advertise up to 24-hour completion windows. If a batch job stalls at hour 21 with a strict 24-hour business SLA, workflows either miss customer deadlines or fail silently.
3. **Rate-Limit (`429`) Thrashing & Silent Dropouts**: Firing parallel synchronous loops triggers TPM/RPM throttling storms, cascading timeouts, and half-completed datasets without deterministic checkpoint recovery.
4. **JSON Truncation & Schema Drift Failures**: Across 100,000 structured outputs, 1%–3% return truncated JSON, trailing markdown fences, or minor type drift (`"42.50"` instead of `42.5`), crashing downstream SQL/n8n pipelines unless repaired cleanly.

### 1.2 Differentiation from Existing Portfolio (`0% Overlap`)
- **`cascadepilot`**: Real-time **synchronous HTTP chat proxy** escalating interactive requests between Tier 1 SLM -> Tier 3 Frontier models.
- **`tokencircuit`**: Gateway **hard spending cap & loop circuit breaker**.
- **`streamlens`**: Inspects **SSE token jitter** on live chat streams.
- **`batchpilot`** *(This Project)*: Purpose-built **asynchronous GenAI batch job compiler, SLA-aware spillover router, and deterministic partial-JSON AST repair engine** unifying OpenAI, Anthropic, and Gemini Batch APIs with strict Zod/JSON Schema completion guarantees.

### 1.3 Portfolio, GitHub, `mtlg.site`, `mtlglabs.space` & LinkedIn Positioning
- **Why Recruiter & LinkedIn Signal is High**: Proves you know how to ship **large-scale GenAI data automation** (hundreds of thousands of records) at half the cost, with SLA guarantees and zero broken JSON rows.
- **GitHub Metadata Coupling (8–12 Topics)**:
  - *Primary Domain*: `llm-batch`, `genai-pipelines`, `ai-finops`
  - *Protocols / Formats*: `jsonl`, `json-schema`, `zod`
  - *Engineering Patterns*: `sla-routing`, `rate-limiter`, `json-repair`
  - *Stack / Category*: `go`, `typescript`, `vercel`

---

## 2. System Architecture

```
+-----------------------------------------------------------------------+
|                     Enterprise Batch Job Inputs                       |
|   NDJSON / CSV Datasets | n8n Bulk Loops | Webhook Micro-Batches      |
+-----------------------------------------------------------------------+
                                   |
                                   v
+-----------------------------------------------------------------------+
|                       batchpilot Orchestrator                         |
|                                                                       |
|  +-------------------------+       +-------------------------------+  |
|  | Job Planner & Cost      |------>| JSONL Partitioner & Deduper   |  |
|  | Estimator (-50% Batch)  |       | - Token-budget shard splits   |  |
|  +-------------------------+       | - Content-hash deduplication  |  |
|                                    +-------------------------------+  |
|                                                    |                  |
|                                                    v                  |
|  +-----------------------------------------------------------------+  |
|  |                SLA-Aware Dual-Lane Scheduler                    |  |
|  |                                                                 |  |
|  |   Lane A: 50%-Off Async Batch APIs (OpenAI / Anthropic / Gemini)|  |
|  |      |                                                          |  |
|  |      +-- Checkpoint Poller checks Elapsed vs Deadline T_SLA --->|  |
|  |                                      |                          |  |
|  |                    T_rem < Buffer? (SLA Spillover Trigger)      |  |
|  |                                      v                          |  |
|  |   Lane B: Token-Bucket Paced Real-Time Sync Fast-Lane           |  |
|  +-----------------------------------------------------------------+  |
|                                                    |                  |
|                                                    v                  |
|  +-----------------------------------------------------------------+  |
|  |        Deterministic Partial-JSON AST Repair & Zod Validator      |  |
|  |  1. Strips ```json fences, control chars & prose wrappers       |  |
|  |  2. Balances unclosed braces/brackets/strings deterministically |  |
|  |  3. Coerces safe scalar drift ("42.5" -> 42.5) via Zod Schema   |  |
|  |  4. Enqueues genuinely unrecoverable rows for micro-retry DLQ   |  |
|  +-----------------------------------------------------------------+  |
+-------------------------------------|---------------------------------+
                                      |
             +------------------------+------------------------+
             v                                                 v
+-------------------------------+         +-----------------------------+
|  Go/TS Engine & NPM SDK       |         |  Vercel Interactive Studio  |
|  - Verified Parquet/JSONL Out |         |  - Live Batch vs Sync Queue |
|  - Exact Cost & SLA Ledger    |         |  - Live JSON AST Repair Lab |
|  - SQLite Checkpoint Resumer  |         |  - Enterprise ROI Calculator|
+-------------------------------+         +-----------------------------+
```

---

## 3. Mathematical & Algorithmic Formulation

### 3.1 Content-Hash Deduplication & Sharding Optimization
Before dispatching $N$ items $\{x_1, \dots, x_N\}$, `batchpilot` computes SHA-256 over canonical `(model, systemPrompt, normalizedUserInput)`. Only unique items $U \le N$ are billed; duplicate rows inherit verified outputs in $O(1)$ lookup at **\$0.00 cost**.

Shards are bounded strictly by provider file size and token ceilings:

$$S_k \subseteq U \quad \text{s.t.} \quad \sum_{x \in S_k} \text{Tokens}(x) \le T_{\text{provider\_max}} \land |S_k| \le 50{,}000 \land \text{Bytes}(S_k) \le 100\text{MB}$$

### 3.2 SLA Spillover Control Law
Let job deadline be $T_{\text{deadline}}$ from submission $t_0$. At polling checkpoint $t$, let $R_{\text{pending}}(t)$ be remaining uncompleted items and let $v_{\text{sync}}$ be the sustainable Token-Bucket fast-lane throughput (items/sec constrained by `min(RPM/60, TPM/(avgTokens*60))`).

The required spillover drain horizon is:

$$T_{\text{drain}}(t) = \frac{R_{\text{pending}}(t)}{v_{\text{sync}}} \cdot (1 + \kappa_{\text{safety}})$$

**Spillover Trigger Rule**: Whenever $t + T_{\text{drain}}(t) \ge T_{\text{deadline}}$, `batchpilot` automatically cancels/partitions pending straggler IDs from Lane A and drains them across Lane B with AIMD (Additive-Increase Multiplicative-Decrease) rate-limit backoff upon any HTTP `429` header (`Retry-After`).

### 3.3 Blended Cost Savings & Effective Unit Cost
With batch discount $\delta = 0.50$, duplicate cache hit ratio $\rho_{\text{dup}}$, and SLA spillover ratio $\gamma_{\text{spill}} \in [0, 1]$:

$$\text{TotalCost} = C_{\text{sync}} \cdot (1 - \rho_{\text{dup}}) \cdot \Big[ (1 - \gamma_{\text{spill}}) \cdot (1 - \delta) + \gamma_{\text{spill}} \Big]$$

Achieving 40%–65% real cost reduction while guaranteeing $100\%$ SLA adherence.

### 3.4 Deterministic Partial-JSON AST Recovery Pipeline
When raw LLM output $y$ fails `JSON.parse`:
1. **Fence & Prefix Stripper**: Locates outermost JSON root token (`{` or `[`) and trims leading commentary or markdown fences.
2. **Deterministic Stack Closure ($O(|y|)$)**: Tracks string escape state and open delimiter stack (`{`, `[`); removes dangling trailing commas or incomplete key tokens (`"status":`) and emits exact closing delimiters (`"`, `]`, `}`).
3. **Schema-Guided Scalar Coercion**: Applies Zod `.preprocess` coercion rules only on safe lossless transforms (numeric strings `"129.99"` -> `129.99`, boolean strings `"true"` -> `true`), tagging repaired rows with `repaired: true` in the audit manifest.

---

## 4. Component Design & Subsystems

### 4.1 Provider Batch Adapters (`packages/providers`)
- Unified adapter interface supporting:
  - **OpenAI Batch API** (`/v1/files` + `/v1/batches`)
  - **Anthropic Message Batches** (`/v1/messages/batches`)
  - **Google Gemini Batch API** (`batches.create`)
- Deterministic Offline/Mock Provider enabling fast unit tests, CI/CD verification, and live interactive simulations with realistic configurable stall/429/truncation profiles.

### 4.2 Dual-Lane SLA Scheduler & AIMD Rate Limiter (`packages/scheduler`)
- Persistent job ledger tracking every item state: `QUEUED`, `BATCH_SUBMITTED`, `SPILLED_TO_SYNC`, `REPAIRED`, `COMPLETED`, `DLQ_FAILED`.
- Guarantees idempotent crash recovery — restarting `batchpilot` never double-bills already completed items.

### 4.3 Partial-JSON Repairer & Zod Gatekeeper (`packages/repair`)
- Pure TypeScript & Go library module exporting `repairAndValidate(rawText, zodSchema)` with exact diff audit trail showing what characters/delimiters were fixed vs. rows rejected to micro-retry DLQ.

---

## 5. Dual Deployment Strategy: CLI/SDK + Vercel Interactive Simulator

### 5.1 Vercel Free-Tier Live Interactive Studio (`apps/web`)
Turns an invisible backend pipeline into an engaging visual product on Vercel:
1. **Interactive SLA Spillover & Cost Simulator**:
   - Visitors select workload scale (`10k`, `100k`, `500k` documents), duplicate rate, target SLA (`2h`, `6h`, `24h`), and simulate a **Provider Batch Stall at Hour 18**.
   - Live SVG telemetry animates items flowing through Content-Hash Deduplication -> 50%-Off Batch Lane -> automatic **AIMD Spillover into Fast-Lane** right before deadline, showing exact dollars saved and `0 missed SLAs`.
2. **Live Partial-JSON AST Repair Sandbox**:
   - Interactive split editor loaded with 5 common production LLM breakages (truncated array, markdown wrapper, trailing comma, unescaped quotes, numeric string drift).
   - Visitors can edit or break the JSON live and watch the deterministic AST repairer + Zod schema validator fix and highlight exact byte edits in `< 1ms` in the browser!
3. **Provider JSONL Export & `n8n` Chunk Config Generator**:
   - Upload or select sample CSV rows, pick target provider (OpenAI / Anthropic / Gemini), and immediately inspect/download properly formatted provider Batch `.jsonl` files + `n8n` polling blueprint JSON.
- **UI & Craft Guarantees**:
  - Responsive layout audited at `320px`, `375px`, `768px`, `1024px`, `1440px`, `1920px`.
  - Strict `white-space: nowrap; flex-shrink: 0;` across all status pills, simulation triggers, provider tabs, and JSON/CSV download buttons.
  - WCAG AA accessible via `accesslumens` check.

---

## 6. Portfolio, `mtlg.site`, `mtlglabs.space`, Resume & LinkedIn Rollout

### 6.1 Integration into `mtlg.site` & `mtlglabs.space`
- Add under `ai` / `devtools` in `projects.json`:
  - `catPill`: `"Batch GenAI Orchestration & FinOps"`
  - `tagsLabs`: `["Batch APIs", "SLA Routing", "JSON AST Repair", "Zod", "FinOps"]`
  - `demoUrl`: `"https://batchpilot.vercel.app"`

### 6.2 LinkedIn 40-Second Technical Post Hook
- Headline angle: *"Why calling LLM APIs synchronously for 100k workflow items wastes 2x budget — and why blind 24h Batch APIs still break production SLAs."*
- Demo clip: Show Batch Lane + Deduplication cutting cost by 58%, simulate a slow batch stall triggering live SLA Spillover, then show corrupted LLM JSON auto-repaired against a Zod schema in < 1ms.

---

## 7. Directory Structure

```
B:\workgit\batchpilot\
├── packages/
│   ├── core/                        # Job ledger, SHA-256 deduplicator, JSONL shard splitter
│   ├── scheduler/                   # Dual-lane SLA controller, AIMD 429 rate-limiter, spillover logic
│   ├── repair/                      # Partial-JSON AST stack repairer & Zod safe coercion gate
│   └── providers/                   # OpenAI, Anthropic, Gemini Batch formatters & mock simulator
├── apps/
│   ├── cli/                         # `batchpilot` CLI (`plan`, `submit`, `watch`, `repair`, `export`)
│   └── web/                         # Vercel React 19 / Next.js SLA Simulator & JSON Repair Studio
│       ├── app/api/                 # Serverless simulation & JSON repair verification routes
│       └── components/              # Queue Visualizer, Cost Waterfall, Live JSON AST Repair Editor
├── examples/                        # Sample datasets + Zod schemas (Invoices, Ticket Triage, Catalogs)
├── tests/                           # 429 backoff tests, SLA spillover tests, AST repair corpus tests
├── .github/workflows/ci.yml
├── vercel.json
├── package.json
├── README.md
└── MASTER_PLAN.md
```

---

## 8. Implementation & Verification Roadmap

1. **Phase 1 — Dedup, JSONL Shard Planner & Provider Formatters**: Build canonical OpenAI/Anthropic/Gemini JSONL serializers, content-hash cache, and token/byte shard limits.
2. **Phase 2 — Dual-Lane SLA Scheduler & AIMD Rate Limiter**: Implement the spillover deadline equation, checkpoint persistence, and 429 backoff tests with controllable fake clocks.
3. **Phase 3 — Partial-JSON AST Repair & Zod Validator**: Implement deterministic stack repairer + coercion audit log tested against 30+ broken JSON edge cases.
4. **Phase 4 — Vercel Interactive Studio & CLI**: Build responsive SLA Spillover Queue Visualizer + Live JSON Repair Workbench + CLI; audit at `320px`–`1920px` and run `accesslumens` WCAG AA checks.
5. **Phase 5 — Verification & Deployment**: Run full Vitest + Playwright suite, deploy live app to Vercel Hobby tier, verify zero 404s, and sync `mtlg.site` / `mtlglabs.space` (screenshots/GIF in final stage).
