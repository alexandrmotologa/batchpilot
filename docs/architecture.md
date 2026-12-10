# Architecture

`batchpilot` separates large-scale GenAI processing into four composable stages so each stage can run independently in CI, from the CLI, or inside serverless API routes.

## 1. Content-hash deduplication and shard planning

Before any item enters a provider batch file, `packages/core` normalizes the request payload and computes a SHA-256 digest over:

- `provider` and `model`
- trimmed `systemPrompt`
- collapsed-whitespace `userInput`
- canonical `schemaHash` (when a structured output schema is supplied)

Duplicate rows map to the first unique `custom_id` in O(1) memory. Only unique items `U <= N` are serialized into `.jsonl` shards.

Each shard `S_k` respects three provider ceilings simultaneously:

1. Item count limit (`|S_k| <= maxItemsPerShard`, e.g. 50,000 for OpenAI Batch).
2. Raw UTF-8 byte limit (`bytes(S_k) <= maxBytesPerShard`, e.g. 100 MB).
3. Enqueued input token ceiling (`sum(tokens(x)) <= maxTokensPerShard`).

## 2. Dual-lane SLA spillover control law

Lane A submits shards to the provider's asynchronous batch endpoint at 50% token pricing. Lane B is a token-bucket paced synchronous client bounded by the workspace's sustainable rate:

```text
v_sync = min(RPM / 60, TPM / (avgTokens * 60))
```

At every polling checkpoint `t`, the scheduler inspects `R_pending(t)` (items not yet completed on Lane A) and computes the required drain horizon with safety factor `kappa_safety`:

```text
T_drain(t) = (R_pending(t) / v_sync) * (1 + kappa_safety)
```

Whenever `t + T_drain(t) >= T_deadline`, the scheduler switches into spillover mode:

1. Cancels or checkpoints pending straggler IDs from Lane A so completed rows are never re-run.
2. Enqueues only unfinished unique IDs onto Lane B.
3. Adjusts Lane B concurrency and request rate via AIMD (Additive Increase, Multiplicative Decrease):
   - On clean response windows, `rate = min(maxRate, rate + alpha)`.
   - On HTTP `429`, `rate = max(minRate, rate * beta)` and waits for the `Retry-After` interval plus bounded jitter.

## 3. Idempotent checkpoint ledger

Every unique item transitions through explicit states persisted in the job ledger:

- `QUEUED`
- `BATCH_SUBMITTED`
- `SPILLED_TO_SYNC`
- `REPAIRED`
- `COMPLETED`
- `DLQ_FAILED`

Duplicate items transition directly to `DEDUP_HIT` once their canonical parent completes. Restarting an interrupted CLI job loads the checkpoint ledger and skips all items already in `COMPLETED` or `REPAIRED`.

## 4. Deterministic partial-JSON AST repair

When `JSON.parse` fails on a model response `y`, `packages/repair` (and the matching `go/repair` package) runs a single-pass O(|y|) scanner:

1. Strips leading prose and markdown code fences (` ```json ` ... ` ``` `).
2. Tracks string literals, backslash escapes, and an explicit delimiter stack (`{`, `[`).
3. Removes trailing commas before closing delimiters and drops dangling incomplete keys (such as `,"status":` at truncation boundaries).
4. Normalizes Python/JS literals (`None`, `True`, `False`, `NaN`, `Infinity`) outside strings.
5. Emits exact closing quotes, brackets, and braces in reverse stack order.
6. Validates against a Zod schema (compiled either directly in TypeScript or dynamically from JSON Schema), applying lossless scalar coercion (`"42.50" -> 42.5`, `"true" -> true`) only when the target field schema expects that primitive type.

Every transformation is appended to a structured audit array (`RepairOperation[]`) so downstream consumers know which rows were parsed cleanly, which were deterministically repaired, and which failed validation and moved to the DLQ.
