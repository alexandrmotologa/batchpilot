#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  deduplicateItems,
  parseDatasetToItems,
  planShards,
  type BatchProviderName,
} from "@batchpilot/core";
import { FileLedgerStore } from "@batchpilot/core/node";
import {
  createLiveAdapter,
  estimateBlendedCost,
  findModelSpec,
  formatItemsToProviderJsonl,
  generateN8nBlueprint,
  PROVIDER_CATALOG,
  SimulatedBatchProvider,
} from "@batchpilot/providers";
import { repairAndValidate, type JsonSchemaNode } from "@batchpilot/repair";
import { DualLaneScheduler } from "@batchpilot/scheduler";

interface ParsedArgs {
  command: string;
  flags: Record<string, string | boolean>;
}

function parseCliArgs(argv: string[]): ParsedArgs {
  const [, , command = "help", ...rest] = argv;
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (!arg.startsWith("--")) continue;
    const eqIdx = arg.indexOf("=");
    if (eqIdx !== -1) {
      flags[arg.slice(2, eqIdx)] = arg.slice(eqIdx + 1);
      continue;
    }
    const key = arg.slice(2);
    const next = rest[i + 1];
    if (next && !next.startsWith("--")) {
      flags[key] = next;
      i += 1;
    } else {
      flags[key] = true;
    }
  }
  return { command, flags };
}

function getStringFlag(flags: Record<string, string | boolean>, key: string, fallback?: string): string {
  const val = flags[key];
  if (typeof val === "string") return val;
  if (fallback !== undefined) return fallback;
  throw new Error(`Missing required flag --${key}`);
}

function getNumberFlag(flags: Record<string, string | boolean>, key: string, fallback: number): number {
  const val = flags[key];
  if (typeof val === "string") {
    const parsed = Number(val);
    if (Number.isFinite(parsed)) return parsed;
    throw new Error(`Invalid numeric value for --${key}: ${val}`);
  }
  return fallback;
}

function validateProvider(raw: string): BatchProviderName {
  if (raw === "openai" || raw === "anthropic" || raw === "gemini") return raw;
  throw new Error(`Unsupported provider "${raw}". Expected openai | anthropic | gemini.`);
}

async function readOptionalSchema(flags: Record<string, string | boolean>): Promise<JsonSchemaNode | undefined> {
  const schemaPath = flags.schema;
  if (typeof schemaPath !== "string") return undefined;
  const content = await readFile(resolve(schemaPath), "utf8");
  return JSON.parse(content) as JsonSchemaNode;
}

function printHelp(): void {
  console.log(`batchpilot CLI

Commands:
  plan          Deduplicate dataset, estimate 50%-off batch cost, and plan JSONL shards
  compile       Write provider-formatted .jsonl shards and dedup lookup manifest
  run           Execute dual-lane SLA batch job (live API key or --simulate)
  watch         Resume and monitor an existing ledger checkpoint without re-billing done items
  repair        Repair and validate broken JSONL outputs against a JSON Schema
  bench-repair  Benchmark TypeScript and Go AST repair throughput across broken JSON payloads
  export-n8n    Generate an importable n8n polling and SLA spillover workflow JSON

Common flags:
  --input <path>        Input CSV or NDJSON dataset
  --provider <name>     openai | anthropic | gemini (default: openai)
  --model <id>          Model ID (default: provider default)
  --system <prompt>     System prompt text
  --template <text>     User prompt template with {{field}} interpolation
  --schema <path>       JSON Schema file path
  --sla-hours <num>     Target SLA deadline in hours (default: 24)
  --out <path>          Output directory or file path
  --simulate            Run deterministic virtual-clock simulation without API keys
  --stall-hour <num>    Simulated batch stall hour (default: 18)
  --ledger <path>       Checkpoint ledger JSON path for idempotent resume
  --count <num>         Row count for bench-repair (default: 5000)
  --json                Emit machine-readable JSON output
`);
}

async function cmdPlan(flags: Record<string, string | boolean>): Promise<void> {
  const inputPath = resolve(getStringFlag(flags, "input"));
  const provider = validateProvider(getStringFlag(flags, "provider", "openai"));
  const modelSpec = findModelSpec(provider, getStringFlag(flags, "model", ""));
  const systemPrompt = getStringFlag(flags, "system", "Return structured JSON.");
  const userPromptTemplate = getStringFlag(flags, "template", "");
  const jsonSchema = await readOptionalSchema(flags);

  const raw = await readFile(inputPath, "utf8");
  const items = parseDatasetToItems(raw, {
    provider,
    model: modelSpec.id,
    systemPrompt,
    userPromptTemplate,
    jsonSchema,
  });

  const dedup = deduplicateItems(items);
  const shardPlan = planShards(dedup.uniqueItems, PROVIDER_CATALOG[provider].shardLimits);
  const avgIn =
    dedup.uniqueItems.length > 0
      ? dedup.uniqueItems.reduce((s, e) => s + e.estimatedInputTokens, 0) / dedup.uniqueItems.length
      : 0;
  const avgOut =
    dedup.uniqueItems.length > 0
      ? dedup.uniqueItems.reduce((s, e) => s + e.estimatedOutputTokens, 0) / dedup.uniqueItems.length
      : 0;

  const cost = estimateBlendedCost({
    totalItems: dedup.stats.totalSubmitted,
    avgInputTokens: avgIn,
    avgOutputTokens: avgOut,
    dedupHitRatio: dedup.stats.dedupHitRatio,
    spilloverRatio: 0,
    model: modelSpec,
  });

  const summary = {
    provider,
    model: modelSpec.id,
    totalItems: dedup.stats.totalSubmitted,
    uniqueItems: dedup.stats.uniqueCount,
    duplicateHits: dedup.stats.duplicateHits,
    dedupHitPct: Number((dedup.stats.dedupHitRatio * 100).toFixed(2)),
    shards: shardPlan.totalShards,
    estimatedBytes: shardPlan.totalBytes,
    estimatedInputTokens: shardPlan.totalInputTokens,
    cost,
  };

  if (flags.json) {
    console.log(JSON.stringify(summary, null, 2));
    return;
  }

  console.log(`Provider: ${provider} (${modelSpec.id})`);
  console.log(`Items: ${summary.totalItems} total -> ${summary.uniqueItems} unique (${summary.duplicateHits} deduplicated, ${summary.dedupHitPct}%)`);
  console.log(`Shards: ${summary.shards} (${summary.estimatedBytes} bytes, ${summary.estimatedInputTokens} input tokens)`);
  console.log(`Estimated Sync Cost:  $${cost.naiveSyncCostUsd.toFixed(6)}`);
  console.log(`Estimated Batch Cost: $${cost.batchpilotCostUsd.toFixed(6)} (savings ${cost.savingsVsSyncPct.toFixed(1)}%)`);
}

async function cmdCompile(flags: Record<string, string | boolean>): Promise<void> {
  const inputPath = resolve(getStringFlag(flags, "input"));
  const outDir = resolve(getStringFlag(flags, "out", "./out"));
  const provider = validateProvider(getStringFlag(flags, "provider", "openai"));
  const modelSpec = findModelSpec(provider, getStringFlag(flags, "model", ""));
  const systemPrompt = getStringFlag(flags, "system", "Return structured JSON.");
  const userPromptTemplate = getStringFlag(flags, "template", "");
  const jsonSchema = await readOptionalSchema(flags);

  const raw = await readFile(inputPath, "utf8");
  const items = parseDatasetToItems(raw, {
    provider,
    model: modelSpec.id,
    systemPrompt,
    userPromptTemplate,
    jsonSchema,
  });
  const dedup = deduplicateItems(items);
  const shardPlan = planShards(dedup.uniqueItems, PROVIDER_CATALOG[provider].shardLimits);

  await mkdir(outDir, { recursive: true });
  const writtenFiles: string[] = [];

  for (const shard of shardPlan.shards) {
    const filePath = join(outDir, `${provider}-${shard.shardId}.jsonl`);
    const jsonl = formatItemsToProviderJsonl(shard.items, provider);
    await writeFile(filePath, `${jsonl}\n`, "utf8");
    writtenFiles.push(filePath);
  }

  const dedupPath = join(outDir, "dedup-manifest.json");
  await writeFile(
    dedupPath,
    JSON.stringify(
      {
        provider,
        model: modelSpec.id,
        stats: dedup.stats,
        duplicateToCanonicalId: dedup.duplicateToCanonicalId,
        hashToCanonicalId: dedup.hashToCanonicalId,
      },
      null,
      2
    ),
    "utf8"
  );
  writtenFiles.push(dedupPath);

  console.log(`Compiled ${shardPlan.totalShards} shard(s) to ${outDir}:`);
  for (const f of writtenFiles) console.log(`  - ${f}`);
}

async function cmdRun(flags: Record<string, string | boolean>): Promise<void> {
  const inputPath = resolve(getStringFlag(flags, "input"));
  const provider = validateProvider(getStringFlag(flags, "provider", "openai"));
  const modelSpec = findModelSpec(provider, getStringFlag(flags, "model", ""));
  const slaHours = getNumberFlag(flags, "sla-hours", 24);
  const stallHour = getNumberFlag(flags, "stall-hour", 18);
  const simulate = Boolean(flags.simulate);
  const jsonSchema = await readOptionalSchema(flags);

  const raw = await readFile(inputPath, "utf8");
  const items = parseDatasetToItems(raw, {
    provider,
    model: modelSpec.id,
    systemPrompt: getStringFlag(flags, "system", "Classify record as JSON."),
    userPromptTemplate: getStringFlag(flags, "template", ""),
    jsonSchema,
  });

  const ledgerPath = typeof flags.ledger === "string" ? resolve(flags.ledger) : undefined;
  const ledger = ledgerPath ? await FileLedgerStore.loadOrCreate(ledgerPath) : undefined;
  const jobId = getStringFlag(flags, "job-id", `job-${provider}-${Date.now()}`);

  const scheduler = new DualLaneScheduler();

  if (simulate) {
    let virtualNow = 1_700_000_000_000;
    const slaMs = slaHours * 3_600_000;
    const stallMs = stallHour > 0 && stallHour < slaHours ? stallHour * 3_600_000 : undefined;
    const adapter = new SimulatedBatchProvider({
      provider,
      seed: 42,
      healthyBatchDurationMs: slaMs * 0.65,
      stallAtMs: stallMs,
      stragglerRatio: 0.35,
      rateLimit429Probability: 0.15,
      retryAfterMs: 500,
      corruptionRate: 0.15,
      unrecoverableRate: 0.0,
      nowMs: () => virtualNow,
    });

    const result = await scheduler.run({
      jobId,
      provider,
      model: modelSpec.id,
      items,
      adapter,
      ledger,
      schema: jsonSchema,
      slaDurationMs: slaMs,
      pollIntervalMs: Math.max(60_000, Math.round(slaMs / 24)),
      virtualClock: {
        startAtMs: virtualNow,
        nowMs: () => virtualNow,
        advanceByMs: (delta) => {
          virtualNow += delta;
        },
      },
    });

    if (flags.json) {
      console.log(JSON.stringify(result, null, 2));
      return;
    }

    console.log(`Simulated job ${result.jobId} (${provider}/${modelSpec.id})`);
    console.log(`SLA Met: ${result.slaMet} | Spillover Triggered: ${result.spilloverTriggered}`);
    console.log(
      `Counts: total=${result.counts.totalItems}, unique=${result.counts.uniqueItems}, dedup=${result.counts.dedupHits}, batch=${result.counts.completedBatch}, fastSync=${result.counts.completedFastSync}, repaired=${result.counts.repairedCount}, dlq=${result.counts.dlqCount}`
    );
    console.log(`Cost: $${result.cost.batchpilotCostUsd.toFixed(6)} (saved ${result.cost.savingsVsSyncPct.toFixed(1)}% vs sync)`);
    return;
  }

  const envKeyName =
    provider === "openai"
      ? "OPENAI_API_KEY"
      : provider === "anthropic"
      ? "ANTHROPIC_API_KEY"
      : "GEMINI_API_KEY";
  const apiKey = process.env[envKeyName];
  if (!apiKey) {
    throw new Error(`Missing ${envKeyName} for live run. Pass --simulate for offline dry-run execution.`);
  }

  const adapter = createLiveAdapter(provider, { apiKey });
  const result = await scheduler.run({
    jobId,
    provider,
    model: modelSpec.id,
    items,
    adapter,
    ledger,
    schema: jsonSchema,
    slaDurationMs: slaHours * 3_600_000,
  });

  console.log(JSON.stringify(result.counts, null, 2));
}

async function cmdRepair(flags: Record<string, string | boolean>): Promise<void> {
  const inputPath = resolve(getStringFlag(flags, "input"));
  const schema = await readOptionalSchema(flags);
  if (!schema) {
    throw new Error("repair requires --schema <path-to-json-schema.json>");
  }

  const rawText = await readFile(inputPath, "utf8");
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const repairedLines: string[] = [];
  const dlqLines: string[] = [];

  for (const line of lines) {
    let customId = "row";
    let rawPayload = line;
    try {
      const obj = JSON.parse(line) as { custom_id?: string; raw?: string };
      if (typeof obj.raw === "string") {
        customId = obj.custom_id ?? customId;
        rawPayload = obj.raw;
      }
    } catch {
      // Treat entire line as raw broken JSON output.
    }

    const res = repairAndValidate(rawPayload, schema);
    if (res.ok) {
      repairedLines.push(
        JSON.stringify({
          custom_id: customId,
          repaired: res.repaired,
          coerced_fields: res.coercedFields,
          operations: res.operations.map((o) => o.type),
          data: res.data,
        })
      );
    } else {
      dlqLines.push(
        JSON.stringify({
          custom_id: customId,
          errors: res.errors,
          operations: res.operations.map((o) => o.type),
          raw: rawPayload,
        })
      );
    }
  }

  if (typeof flags.out === "string") {
    const outPath = resolve(flags.out);
    await mkdir(resolve(outPath, ".."), { recursive: true });
    await writeFile(outPath, `${repairedLines.join("\n")}\n`, "utf8");
  }
  if (typeof flags.dlq === "string") {
    const dlqPath = resolve(flags.dlq);
    await mkdir(resolve(dlqPath, ".."), { recursive: true });
    await writeFile(dlqPath, `${dlqLines.join("\n")}\n`, "utf8");
  }

  console.log(
    JSON.stringify(
      {
        totalRows: lines.length,
        validOrRepaired: repairedLines.length,
        dlqRejected: dlqLines.length,
      },
      null,
      2
    )
  );
}

async function cmdExportN8n(flags: Record<string, string | boolean>): Promise<void> {
  const provider = validateProvider(getStringFlag(flags, "provider", "openai"));
  const modelSpec = findModelSpec(provider, getStringFlag(flags, "model", ""));
  const slaHours = getNumberFlag(flags, "sla-hours", 24);
  const blueprint = generateN8nBlueprint({
    provider,
    model: modelSpec.id,
    slaHours,
  });

  const serialized = JSON.stringify(blueprint, null, 2);
  if (typeof flags.out === "string") {
    const outPath = resolve(flags.out);
    await mkdir(resolve(outPath, ".."), { recursive: true });
    await writeFile(outPath, `${serialized}\n`, "utf8");
    console.log(`Wrote n8n blueprint to ${outPath}`);
    return;
  }
  console.log(serialized);
}

async function cmdWatch(flags: Record<string, string | boolean>): Promise<void> {
  const ledgerPath = resolve(getStringFlag(flags, "ledger"));
  const ledger = await FileLedgerStore.loadOrCreate(ledgerPath);
  const snapshot = ledger.getSnapshot();
  if (snapshot.jobId === "uninitialized") {
    throw new Error(`No existing job ledger found at ${ledgerPath}`);
  }

  const completedCount = ledger.getCompletedUniqueIds().length;
  const pendingCount = ledger.getPendingUniqueIds().length;
  console.log(
    `Loaded ledger ${snapshot.jobId} (${snapshot.provider}/${snapshot.model}): ${completedCount} done, ${pendingCount} pending`
  );

  if (pendingCount === 0) {
    console.log("All unique items are already completed in this checkpoint.");
    return;
  }

  if (typeof flags.input !== "string") {
    console.log("Pass --input <dataset> to resume remaining pending items.");
    return;
  }

  await cmdRun({
    ...flags,
    provider: snapshot.provider,
    model: snapshot.model,
    "job-id": snapshot.jobId,
  });
}

async function cmdBenchRepair(flags: Record<string, string | boolean>): Promise<void> {
  const count = Math.max(100, Math.round(getNumberFlag(flags, "count", 5000)));
  const corpus = [
    '```json\n{"ticket_id":"T1","priority":"p1","needs_escalation":"true","confidence":"0.94"}\n```',
    'Here is output:\n{"ticket_id":"T2","priority":"p0","needs_escalation":true,"confidence":0.98,"summary":',
    '{"ticket_id":"T3","priority":"p2","needs_escalation":false,"confidence":0.87,"summary":"Slow query',
    '{"ticket_id":"T4","priority":"p1","needs_escalation":True,"confidence":0.91,"extra":None,}',
  ];
  const schema: JsonSchemaNode = {
    type: "object",
    required: ["ticket_id", "priority", "needs_escalation", "confidence"],
    properties: {
      ticket_id: { type: "string" },
      priority: { type: "string" },
      needs_escalation: { type: "boolean" },
      confidence: { type: "number" },
      summary: { type: "string" },
    },
  };

  const rows = Array.from({ length: count }, (_, idx) => corpus[idx % corpus.length]);

  const tsStart = performance.now();
  let tsValid = 0;
  for (const r of rows) {
    const res = repairAndValidate(r, schema);
    if (res.ok) tsValid += 1;
  }
  const tsElapsedMs = Math.max(0.1, performance.now() - tsStart);

  // Attempt Go companion stream repair benchmark when Go toolchain is installed
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
  const goDir = join(repoRoot, "go");
  let goSummary: { elapsedMs: number; rowsPerSec: number } | null = null;

  const stdinPayload = rows.map((r) => r.replace(/\n/g, " ")).join("\n") + "\n";
  const goStart = performance.now();
  const goRun = spawnSync("go", ["run", "./cmd/batchpilot-repair"], {
    cwd: goDir,
    input: stdinPayload,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
  if (goRun.status === 0) {
    const goElapsedMs = Math.max(0.1, performance.now() - goStart);
    goSummary = {
      elapsedMs: Number(goElapsedMs.toFixed(2)),
      rowsPerSec: Math.round((count / goElapsedMs) * 1000),
    };
  }

  const report = {
    count,
    typescript: {
      validRows: tsValid,
      elapsedMs: Number(tsElapsedMs.toFixed(2)),
      rowsPerSec: Math.round((count / tsElapsedMs) * 1000),
      avgMicrosecondsPerRow: Number(((tsElapsedMs * 1000) / count).toFixed(2)),
    },
    goCompanion: goSummary ?? "go toolchain unavailable",
  };

  console.log(JSON.stringify(report, null, 2));
}

async function main(): Promise<void> {
  const { command, flags } = parseCliArgs(process.argv);
  switch (command) {
    case "plan":
      await cmdPlan(flags);
      break;
    case "compile":
      await cmdCompile(flags);
      break;
    case "run":
      await cmdRun(flags);
      break;
    case "watch":
      await cmdWatch(flags);
      break;
    case "repair":
      await cmdRepair(flags);
      break;
    case "bench-repair":
      await cmdBenchRepair(flags);
      break;
    case "export-n8n":
      await cmdExportN8n(flags);
      break;
    case "help":
    case "--help":
    case "-h":
      printHelp();
      break;
    default:
      console.error(`Unknown command: ${command}`);
      printHelp();
      process.exit(1);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
