# API and package reference

## Workspace packages

### `@batchpilot/core`

- `computeRequestHash(item)`: returns a 64-character SHA-256 hex digest for canonical deduplication.
- `deduplicateItems(items)`: splits input records into `{ uniqueItems, duplicateMap, stats }`.
- `estimateTokens(text)`: estimates token count for planning and shard sizing.
- `planShards(items, limits)`: groups unique items into byte-, count-, and token-bounded shards.
- `MemoryLedgerStore` / `FileLedgerStore`: idempotent state persistence for job checkpoints.

### `@batchpilot/providers`

- `PROVIDER_CATALOG`: pricing, batch discount, max shard limits, and default sync RPM/TPM rates for OpenAI, Anthropic, and Gemini models.
- `formatProviderJsonl(items, options)`: serializes items into OpenAI `/v1/batches`, Anthropic `/v1/messages/batches`, or Gemini `batchGenerateContent` JSONL strings.
- `createProviderAdapter(config)`: returns a live HTTP adapter (`OpenAIBatchAdapter`, `AnthropicBatchAdapter`, `GeminiBatchAdapter`) or `SimulatedBatchProvider`.
- `generateN8nBlueprint(options)`: produces an importable `n8n` workflow JSON object for batch submission, polling, spillover branching, and JSON repair.

### `@batchpilot/repair`

- `repairJson(rawText)`: runs the deterministic AST stack repairer and returns `{ repairedText, operations, parseSuccess, parsed }`.
- `jsonSchemaToZod(schema)`: compiles a JSON Schema (object, array, string, number, integer, boolean, enum, nullable, required/optional) into a Zod validator with schema-aware coercion metadata.
- `repairAndValidate(rawText, schemaOrZod)`: runs repair, schema-guided lossless scalar coercion, and validation, returning `{ ok, data, repaired, coercedFields, operations, errors }`.

### `@batchpilot/scheduler`

- `AimdRateLimiter`: token-bucket rate limiter implementing additive increase and multiplicative decrease on HTTP `429`.
- `computeDrainHorizonSec(pendingCount, syncItemsPerSec, safetyFactor)`: evaluates the SLA spillover control law.
- `DualLaneScheduler`: orchestrates Lane A batch submission, checkpoint polling, Lane B SLA spillover, AST repair, and DLQ routing.

## Web Studio HTTP routes (`apps/web`)

### `GET /api/health`

Returns service status, package versions, and available provider/model presets.

### `GET /api/openapi.json`

Returns the OpenAPI 3.1 JSON specification for all Studio endpoints.

### `POST /api/simulate`

Runs a full `DualLaneScheduler` simulation using `SimulatedBatchProvider` (with optional `customRpm` and `customTpm` overrides) and returns the time-series timeline, cost comparison, 3-way strategy comparison, spillover timestamp, and 429 recovery trace.

### `POST /api/repair`

Runs `repairAndValidate` on a submitted raw LLM response and JSON Schema, returning repaired JSON, byte-level operations, coerced field paths, validation errors (if any), and execution time in milliseconds.

### `POST /api/repair-batch`

Accepts a multi-line JSONL output stream (`auto`, `openai`, `anthropic`, `gemini`, or `raw`), repairs and validates every line against a JSON Schema, and returns per-row status plus downloadable `repaired.jsonl` and `dlq.jsonl` payloads.

### `POST /api/compile`

Parses uploaded or pasted CSV/NDJSON records, deduplicates via SHA-256, splits into provider `.jsonl` shards, and returns the formatted shards, dedup map summary, cost estimate, and `n8n` workflow blueprint JSON.

### `POST /api/run-live`

Executes a micro-batch (up to 15 rows) against live OpenAI, Anthropic, or Gemini APIs using an ephemeral request-scoped key, supporting AIMD fast-lane sync execution with AST repair as well as async batch shard submission and polling.
