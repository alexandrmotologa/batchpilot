# batchpilot

Asynchronous GenAI batch orchestrator for OpenAI Batch, Anthropic Message Batches, and Google Gemini Batch APIs.

Teams running high-volume GenAI jobs (support ticket triage, CRM enrichment, invoice line-item extraction, catalog generation) pay double when they send offline datasets through synchronous chat endpoints. Provider batch APIs cut token prices by 50%, but their completion windows stretch up to 24 hours and do not guarantee strict business deadlines. Across 100,000+ structured completions, a small slice of rows also returns truncated JSON, markdown code fences, or stringified scalars that break downstream pipelines.

`batchpilot` solves both problems in one pipeline:

- **Pre-flight SHA-256 deduplication**: hashes canonical `(model, systemPrompt, normalizedInput, schemaHash)` tuples before submission so duplicate records reuse verified outputs at zero token cost.
- **Token and byte shard planning**: splits datasets into provider-compliant `.jsonl` shards bounded by item count, byte size, and enqueued token ceilings.
- **Dual-lane SLA spillover scheduler**: monitors remaining pending items against the job deadline. When the estimated fast-lane drain time reaches the remaining SLA buffer, it routes stragglers from the 50%-off batch lane to the synchronous fast lane governed by an AIMD HTTP `429` rate limiter.
- **Deterministic partial-JSON AST repair**: strips prose wrappers and markdown fences, balances unclosed strings, brackets, and braces in linear time, performs lossless scalar coercion guided by Zod or JSON Schema, records a byte-level repair audit trail, and routes unrecoverable items to a dead-letter queue (`dlq.jsonl`).
- **Interactive web studio and CLI**: includes a Next.js workbench for simulating SLA spillover queues, calculating enterprise ROI, repairing broken JSON payloads live, and compiling provider `.jsonl` shards plus `n8n` polling workflows.

## Architecture

1. **Input normalization**: accepts NDJSON or RFC-4180 CSV datasets with a prompt template and target schema.
2. **Dedup and sharding (`@batchpilot/core`)**: computes SHA-256 content hashes, builds an O(1) lookup table for duplicate rows, estimates BPE token counts, and splits unique requests into provider shards.
3. **Provider formatting and adapters (`@batchpilot/providers`)**: serializes canonical payloads for OpenAI (`/v1/files` + `/v1/batches`), Anthropic (`/v1/messages/batches`), and Gemini (`batches.create`), plus a deterministic simulation adapter for dry runs and testing.
4. **Dual-lane SLA scheduler (`@batchpilot/scheduler`)**: polls batch checkpoints, evaluates the spillover control law against `T_deadline`, and drains stragglers through an AIMD token bucket that backs off on HTTP `429` `Retry-After` headers.
5. **AST repair and Go companion module (`@batchpilot/repair` and `go/`)**: repairs partial JSON outputs in TypeScript and Go with identical deterministic stack rules and schema-aware coercion.

For mathematical details and internal interfaces, read [Architecture](docs/architecture.md) and [API Reference](docs/api-reference.md).

## Workspace layout

```text
batchpilot/
├── packages/
│   ├── core/          SHA-256 deduplicator, token estimator, JSONL shard planner, checkpoint ledger
│   ├── providers/     OpenAI, Anthropic, Gemini batch/sync adapters, pricing catalog, n8n generator
│   ├── repair/        Deterministic partial-JSON AST repairer, dynamic JSON Schema -> Zod gatekeeper
│   └── scheduler/     Dual-lane SLA spillover controller, AIMD 429 rate limiter, DLQ router
├── go/
│   ├── dedup/         Canonical SHA-256 request deduplication in Go
│   ├── repair/        Deterministic partial-JSON stack repairer in Go
│   └── cmd/           CLI binary for high-throughput stream repair
├── apps/
│   ├── cli/           Executable CLI (plan, compile, run, repair, export-n8n)
│   └── web/           Next.js Vercel Studio (Simulator, ROI Calculator, AST Repair Lab, JSONL Compiler)
├── examples/          Sample datasets and schemas for ticket triage, CRM enrichment, and invoices
├── docs/              Architecture notes and API reference
└── tests/             Vitest integration and edge-case corpus tests
```

## Quick start

Install dependencies and build all workspace packages:

```bash
npm install
npm run build:packages
```

Run the test suites (TypeScript and Go):

```bash
npm test
cd go && go test ./...
```

Start the local web studio:

```bash
npm run dev
```

## CLI usage

Plan a batch job from a sample CSV dataset and inspect deduplication savings and shard splits:

```bash
node apps/cli/dist/index.js plan \
  --input examples/support-tickets.csv \
  --provider openai \
  --model gpt-4o-mini \
  --system "Classify support ticket priority and category as JSON." \
  --sla-hours 6
```

Compile provider-ready `.jsonl` shards and a deduplication manifest:

```bash
node apps/cli/dist/index.js compile \
  --input examples/support-tickets.csv \
  --provider anthropic \
  --model claude-3-5-haiku-latest \
  --out ./out/anthropic
```

Run a dual-lane SLA simulation with a provider stall at hour 18 and persistent ledger checkpointing:

```bash
node apps/cli/dist/index.js run \
  --input examples/support-tickets.csv \
  --provider openai \
  --model gpt-4o-mini \
  --simulate \
  --stall-hour 18 \
  --sla-hours 24 \
  --ledger .batchpilot/job-01.json
```

Resume an interrupted batch job from its checkpoint ledger without re-billing completed rows:

```bash
node apps/cli/dist/index.js watch \
  --ledger .batchpilot/job-01.json \
  --input examples/support-tickets.csv \
  --simulate
```

Repair a broken JSONL output file against a JSON Schema:

```bash
node apps/cli/dist/index.js repair \
  --input examples/broken-outputs.jsonl \
  --schema examples/ticket-schema.json \
  --out ./out/repaired.jsonl \
  --dlq ./out/dlq.jsonl
```

Benchmark TypeScript and Go partial-JSON repair throughput across truncated payloads:

```bash
node apps/cli/dist/index.js bench-repair --count 5000
```

Export an importable `n8n` polling workflow for a provider:

```bash
node apps/cli/dist/index.js export-n8n \
  --provider gemini \
  --model gemini-2.5-flash \
  --out ./out/gemini-batch-n8n.json
```

## Configuration

Live provider runs read keys from environment variables (see `.env.example`):

- `OPENAI_API_KEY`: enables live OpenAI `/v1/files`, `/v1/batches`, and `/v1/chat/completions` calls.
- `ANTHROPIC_API_KEY`: enables live Anthropic `/v1/messages/batches` and `/v1/messages` calls.
- `GEMINI_API_KEY`: enables live Google Gemini batch and `generateContent` calls.

Simulation, JSONL compilation, AST repair, ROI modeling, and `n8n` blueprint generation work locally without API keys.

## License

MIT
