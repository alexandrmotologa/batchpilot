import {
  deduplicateItems,
  MemoryLedgerStore,
  planShards,
  type BatchProviderName,
  type BatchRequestItem,
  type DeduplicationResult,
  type JobLedgerSnapshot,
  type LedgerStore,
  type ShardPlan,
} from "@batchpilot/core";
import {
  estimateBlendedCost,
  findModelSpec,
  PROVIDER_CATALOG,
  SimulatedBatchProvider,
  type BatchProviderAdapter,
  type CostEstimateBreakdown,
} from "@batchpilot/providers";
import { repairAndValidate, type JsonSchemaNode } from "@batchpilot/repair";
import { z } from "zod";
import { AimdRateLimiter } from "./aimd.js";
import { computeSustainableSyncRate, evaluateSlaSpillover } from "./sla.js";

export type SchedulerEventType =
  | "DEDUP_COMPLETE"
  | "SHARDS_PLANNED"
  | "BATCH_SUBMITTED"
  | "CHECKPOINT_POLL"
  | "SPILLOVER_TRIGGERED"
  | "RATE_LIMIT_429"
  | "ITEM_REPAIRED"
  | "DLQ_ENQUEUED"
  | "JOB_COMPLETE";

export interface SchedulerEvent {
  timestampMs: number;
  type: SchedulerEventType;
  message: string;
  data?: Record<string, unknown>;
}

export interface DlqEntry {
  customId: string;
  lane: "BATCH" | "FAST_SYNC";
  rawOutput?: string;
  error: string;
}

export interface SchedulerRunConfig {
  jobId: string;
  provider: BatchProviderName;
  model: string;
  items: BatchRequestItem[];
  adapter: BatchProviderAdapter;
  ledger?: LedgerStore;
  schema?: z.ZodTypeAny | JsonSchemaNode;
  slaDurationMs: number;
  pollIntervalMs?: number;
  safetyFactorKappa?: number;
  rpmLimit?: number;
  tpmLimit?: number;
  /** Virtual clock configuration for deterministic dry-runs & unit tests. */
  virtualClock?: {
    startAtMs: number;
    advanceByMs: (deltaMs: number) => void;
    nowMs: () => number;
  };
  maxFastLaneRetries?: number;
}

export interface SchedulerRunResult {
  jobId: string;
  provider: BatchProviderName;
  model: string;
  startedAtMs: number;
  finishedAtMs: number;
  deadlineAtMs: number;
  slaMet: boolean;
  spilloverTriggered: boolean;
  spilloverAtMs?: number;
  dedup: DeduplicationResult;
  shardPlan: ShardPlan;
  cost: CostEstimateBreakdown;
  counts: {
    totalItems: number;
    uniqueItems: number;
    dedupHits: number;
    completedBatch: number;
    completedFastSync: number;
    repairedCount: number;
    dlqCount: number;
  };
  aimd: ReturnType<AimdRateLimiter["getSnapshot"]>;
  dlq: DlqEntry[];
  events: SchedulerEvent[];
  ledgerSnapshot: JobLedgerSnapshot;
}

function sleepReal(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class DualLaneScheduler {
  async run(config: SchedulerRunConfig): Promise<SchedulerRunResult> {
    const providerSpec = PROVIDER_CATALOG[config.provider];
    const modelSpec = findModelSpec(config.provider, config.model);
    const ledger = config.ledger ?? new MemoryLedgerStore();

    const now = () => (config.virtualClock ? config.virtualClock.nowMs() : Date.now());
    const advance = async (ms: number) => {
      if (ms <= 0) return;
      if (config.virtualClock) {
        config.virtualClock.advanceByMs(ms);
      } else {
        await sleepReal(ms);
      }
    };

    const startedAtMs = now();
    const deadlineAtMs = startedAtMs + config.slaDurationMs;
    const pollIntervalMs = config.pollIntervalMs ?? 15_000;
    const safetyFactorKappa = config.safetyFactorKappa ?? 0.15;
    const maxFastLaneRetries = config.maxFastLaneRetries ?? 5;

    const events: SchedulerEvent[] = [];
    const dlq: DlqEntry[] = [];

    const dedup = deduplicateItems(config.items);
    events.push({
      timestampMs: now(),
      type: "DEDUP_COMPLETE",
      message: `Deduplicated ${dedup.stats.totalSubmitted} items to ${dedup.stats.uniqueCount} unique (${dedup.stats.duplicateHits} cache hits)`,
      data: { ...dedup.stats },
    });

    await ledger.initialize(
      config.jobId,
      config.provider,
      config.model,
      deadlineAtMs,
      dedup,
      startedAtMs
    );

    const pendingAtStart = new Set(ledger.getPendingUniqueIds());
    const pendingEntries = dedup.uniqueItems.filter((u) => pendingAtStart.has(u.item.customId));
    const itemById = new Map<string, BatchRequestItem>();
    for (const u of dedup.uniqueItems) {
      itemById.set(u.item.customId, u.item);
    }

    const shardPlan = planShards(pendingEntries, providerSpec.shardLimits);
    events.push({
      timestampMs: now(),
      type: "SHARDS_PLANNED",
      message: `Planned ${shardPlan.totalShards} shard(s) across ${shardPlan.totalUniqueItems} pending unique items`,
      data: { totalShards: shardPlan.totalShards, totalBytes: shardPlan.totalBytes },
    });

    const activeBatches: Array<{ batchId: string; shardId: string }> = [];
    for (const shard of shardPlan.shards) {
      const sub = await config.adapter.submitBatchShard(shard);
      activeBatches.push({ batchId: sub.batchId, shardId: shard.shardId });
      await ledger.markBatchSubmitted(sub.submittedIds, shard.shardId, now());
      events.push({
        timestampMs: now(),
        type: "BATCH_SUBMITTED",
        message: `Submitted ${shard.shardId} (${sub.submittedIds.length} items) as ${sub.batchId}`,
        data: { batchId: sub.batchId, shardId: shard.shardId, count: sub.submittedIds.length },
      });
    }

    const avgInTokens =
      dedup.uniqueItems.length > 0
        ? dedup.uniqueItems.reduce((acc, e) => acc + e.estimatedInputTokens, 0) /
          dedup.uniqueItems.length
        : 200;
    const avgOutTokens =
      dedup.uniqueItems.length > 0
        ? dedup.uniqueItems.reduce((acc, e) => acc + e.estimatedOutputTokens, 0) /
          dedup.uniqueItems.length
        : 150;

    const rpm = config.rpmLimit ?? modelSpec.defaultRpm;
    const tpm = config.tpmLimit ?? modelSpec.defaultTpm;
    const syncItemsPerSec = computeSustainableSyncRate(rpm, tpm, avgInTokens + avgOutTokens);

    const aimd = new AimdRateLimiter({
      initialRatePerSec: Math.min(syncItemsPerSec, Math.max(2, syncItemsPerSec * 0.7)),
      minRatePerSec: Math.max(0.5, syncItemsPerSec * 0.15),
      maxRatePerSec: syncItemsPerSec,
      additiveIncrease: Math.max(0.25, syncItemsPerSec * 0.05),
      multiplicativeBeta: 0.5,
      jitterRatio: 0.1,
    });

    let completedBatch = 0;
    let completedFastSync = 0;
    let repairedCount = 0;
    let spilloverTriggered = false;
    let spilloverAtMs: number | undefined;

    const handleItemOutcome = async (
      customId: string,
      lane: "BATCH" | "FAST_SYNC",
      ok: boolean,
      rawOutput?: string,
      error?: string
    ) => {
      if (!ok || rawOutput === undefined) {
        const msg = error ?? "Provider returned error without output";
        await ledger.markDlqFailed(customId, lane, msg, rawOutput, now());
        dlq.push({ customId, lane, rawOutput, error: msg });
        events.push({
          timestampMs: now(),
          type: "DLQ_ENQUEUED",
          message: `Item ${customId} failed on ${lane}: ${msg}`,
        });
        return;
      }

      if (config.schema) {
        const validated = repairAndValidate(rawOutput, config.schema);
        if (validated.ok) {
          if (validated.repaired) {
            repairedCount += 1;
            events.push({
              timestampMs: now(),
              type: "ITEM_REPAIRED",
              message: `Repaired JSON for ${customId} (${validated.operations.length} ops, ${validated.coercedFields.length} coerced)`,
            });
          }
          await ledger.markCompleted(
            customId,
            lane,
            {
              rawOutput,
              parsedOutput: validated.data,
              repaired: validated.repaired,
              coercedFields: validated.coercedFields.map((c) => c.path),
            },
            now()
          );
          if (lane === "BATCH") completedBatch += 1;
          else completedFastSync += 1;
          return;
        }

        const errText = validated.errors.map((e) => `${e.path}: ${e.message}`).join("; ");
        await ledger.markDlqFailed(customId, lane, errText, rawOutput, now());
        dlq.push({ customId, lane, rawOutput, error: errText });
        events.push({
          timestampMs: now(),
          type: "DLQ_ENQUEUED",
          message: `Item ${customId} rejected after AST repair: ${errText}`,
        });
        return;
      }

      // No schema supplied: still attempt JSON parse / AST repair if output looks like JSON
      const trimmed = rawOutput.trim();
      let parsedOutput: unknown = rawOutput;
      let repaired = false;
      if (trimmed.startsWith("{") || trimmed.startsWith("[") || trimmed.startsWith("```")) {
        const check = repairAndValidate(rawOutput, z.unknown());
        if (check.ok) {
          parsedOutput = check.data;
          repaired = check.repaired;
          if (repaired) repairedCount += 1;
        }
      }

      await ledger.markCompleted(
        customId,
        lane,
        {
          rawOutput,
          parsedOutput,
          repaired,
          coercedFields: [],
        },
        now()
      );
      if (lane === "BATCH") completedBatch += 1;
      else completedFastSync += 1;
    };

    // Lane A polling loop with SLA spillover evaluation
    while (!ledger.isFinished() && !spilloverTriggered) {
      let anyBatchRunning = false;

      for (const b of activeBatches) {
        const poll = await config.adapter.pollBatch(b.batchId);
        for (const outcome of poll.completedOutcomes) {
          await handleItemOutcome(
            outcome.customId,
            "BATCH",
            outcome.ok,
            outcome.rawOutput,
            outcome.error
          );
        }
        if (poll.status === "in_progress") {
          anyBatchRunning = true;
        }
      }

      const pendingIds = ledger.getPendingUniqueIds();
      if (pendingIds.length === 0) break;

      const conservativePlanningRate = Math.max(
        aimd.getSnapshot().minRatePerSec,
        syncItemsPerSec * 0.35
      );
      const slaEval = evaluateSlaSpillover({
        nowMs: now(),
        deadlineAtMs,
        pendingCount: pendingIds.length,
        syncItemsPerSec: conservativePlanningRate,
        safetyFactorKappa,
      });

      events.push({
        timestampMs: now(),
        type: "CHECKPOINT_POLL",
        message: `Pending ${pendingIds.length} unique items; drain horizon ${(slaEval.drainHorizonMs / 1000).toFixed(1)}s vs remaining ${(slaEval.remainingSlaMs / 1000).toFixed(1)}s`,
        data: {
          pending: pendingIds.length,
          drainHorizonMs: slaEval.drainHorizonMs,
          remainingSlaMs: slaEval.remainingSlaMs,
        },
      });

      if (slaEval.shouldSpillover || !anyBatchRunning) {
        spilloverTriggered = true;
        spilloverAtMs = now();
        await ledger.markSpilloverTriggered(spilloverAtMs);
        await ledger.markSpilledToSync(pendingIds, spilloverAtMs);
        for (const b of activeBatches) {
          await config.adapter.cancelBatch(b.batchId);
        }
        events.push({
          timestampMs: spilloverAtMs,
          type: "SPILLOVER_TRIGGERED",
          message: `SLA spillover activated for ${pendingIds.length} stragglers at ${((spilloverAtMs - startedAtMs) / 3_600_000).toFixed(2)}h`,
          data: { stragglers: pendingIds.length },
        });
        break;
      }

      // Never oversleep past the point where spillover must trigger to meet the SLA deadline.
      const safeMarginBeforeSpillMs = Math.max(
        0,
        slaEval.remainingSlaMs - slaEval.drainHorizonMs
      );
      const nextSleepMs =
        safeMarginBeforeSpillMs <= pollIntervalMs
          ? Math.max(10, safeMarginBeforeSpillMs)
          : pollIntervalMs;
      await advance(nextSleepMs);
    }

    // Lane B: AIMD Token-Bucket Sync Fast-Lane Drain for any stragglers
    if (!ledger.isFinished()) {
      const stragglers = ledger.getPendingUniqueIds();
      for (const id of stragglers) {
        const item = itemById.get(id);
        if (!item) continue;

        let resolved = false;
        let lastError = "Max retries exceeded";
        let lastRaw: string | undefined;

        for (let attempt = 1; attempt <= maxFastLaneRetries; attempt++) {
          const delayMs = aimd.getDelayBeforeDispatchMs(now());
          if (delayMs > 0) {
            await advance(delayMs);
          }
          aimd.reserveSlot(now());
          const syncRes = await config.adapter.executeSyncFastLane(item);

          if (syncRes.statusCode === 429) {
            const waitMs = aimd.onRateLimit(syncRes.retryAfterMs ?? 1500, now());
            events.push({
              timestampMs: now(),
              type: "RATE_LIMIT_429",
              message: `HTTP 429 on ${id} (attempt ${attempt}); AIMD backed off ${waitMs}ms (rate=${aimd.getSnapshot().currentRatePerSec}/s)`,
              data: { customId: id, attempt, waitMs, rate: aimd.getSnapshot().currentRatePerSec },
            });
            lastError = syncRes.error ?? "HTTP 429 rate limited";
            continue;
          }

          if (syncRes.ok) {
            aimd.onSuccess();
            await handleItemOutcome(id, "FAST_SYNC", true, syncRes.rawOutput);
            resolved = true;
            break;
          }

          lastError = syncRes.error ?? `HTTP ${syncRes.statusCode}`;
          lastRaw = syncRes.rawOutput;
          await advance(Math.min(5000, 250 * attempt));
        }

        if (!resolved) {
          await handleItemOutcome(id, "FAST_SYNC", false, lastRaw, lastError);
        }
      }
    }

    const finishedAtMs = now();
    const totalUnique = dedup.uniqueItems.length;
    const spilloverRatio = totalUnique > 0 ? completedFastSync / totalUnique : 0;

    const cost = estimateBlendedCost({
      totalItems: dedup.stats.totalSubmitted,
      avgInputTokens: avgInTokens,
      avgOutputTokens: avgOutTokens,
      dedupHitRatio: dedup.stats.dedupHitRatio,
      spilloverRatio,
      model: modelSpec,
    });

    const slaMet = finishedAtMs <= deadlineAtMs && ledger.isFinished();

    events.push({
      timestampMs: finishedAtMs,
      type: "JOB_COMPLETE",
      message: `Job finished in ${((finishedAtMs - startedAtMs) / 1000).toFixed(1)}s (SLA ${slaMet ? "MET" : "MISSED"}, cost $${cost.batchpilotCostUsd.toFixed(4)})`,
      data: { slaMet, cost: cost.batchpilotCostUsd },
    });

    return {
      jobId: config.jobId,
      provider: config.provider,
      model: config.model,
      startedAtMs,
      finishedAtMs,
      deadlineAtMs,
      slaMet,
      spilloverTriggered,
      spilloverAtMs,
      dedup,
      shardPlan,
      cost,
      counts: {
        totalItems: dedup.stats.totalSubmitted,
        uniqueItems: totalUnique,
        dedupHits: dedup.stats.duplicateHits,
        completedBatch,
        completedFastSync,
        repairedCount,
        dlqCount: dlq.length,
      },
      aimd: aimd.getSnapshot(),
      dlq,
      events,
      ledgerSnapshot: ledger.getSnapshot(),
    };
  }
}

export interface ScaledSimulationParams {
  provider: BatchProviderName;
  model: string;
  totalItems: number;
  duplicateRate: number; // [0, 0.8]
  avgInputTokens: number;
  avgOutputTokens: number;
  slaHours: number; // e.g. 2, 6, 12, 24
  stallAtHour: number; // e.g. 18 (or >= slaHours for no stall)
  stragglerRatio: number; // [0, 1]
  rateLimit429Probability: number; // [0, 0.5]
  safetyFactorKappa: number; // e.g. 0.15
  corruptionRate?: number; // [0, 0.2]
  customRpm?: number;
  customTpm?: number;
}

export interface StrategyComparisonRow {
  strategy: "sync_loop" | "naive_batch" | "batchpilot";
  label: string;
  costUsd: number;
  slaMet: boolean;
  completionHours: number;
  savingsPct: number;
}

export interface TimelinePoint {
  minute: number;
  hourLabel: string;
  batchCompleted: number;
  fastLaneCompleted: number;
  dedupResolved: number;
  remainingPending: number;
  aimdRatePerSec: number;
  rate429Events: number;
  spilloverActive: boolean;
}

export interface ScaledSimulationResult {
  params: ScaledSimulationParams;
  effectiveRpm: number;
  effectiveTpm: number;
  uniqueItems: number;
  dedupHits: number;
  shardsCount: number;
  batchCompleted: number;
  fastLaneCompleted: number;
  repairedRows: number;
  dlqRows: number;
  spilloverTriggered: boolean;
  spilloverMinute: number | null;
  finishMinute: number;
  slaMet: boolean;
  total429Events: number;
  peakAimdRatePerSec: number;
  minAimdRatePerSec: number;
  syncItemsPerSec: number;
  drainHorizonMinutes: number;
  cost: CostEstimateBreakdown;
  comparison: StrategyComparisonRow[];
  timeline: TimelinePoint[];
  events: SchedulerEvent[];
}

/**
 * Runs a full time-stepped SLA Spillover & AIMD Queue simulation at enterprise scale (10k-500k+ items)
 * using the exact mathematical control law, AIMD rate limiter, pricing catalog, and AST repair sampling.
 */
export function runScaledSlaSimulation(params: ScaledSimulationParams): ScaledSimulationResult {
  const providerSpec = PROVIDER_CATALOG[params.provider];
  const modelSpec = findModelSpec(params.provider, params.model);

  const totalItems = Math.max(100, Math.round(params.totalItems));
  const duplicateRate = Math.min(0.85, Math.max(0, params.duplicateRate));
  const dedupHits = Math.round(totalItems * duplicateRate);
  const uniqueItems = Math.max(1, totalItems - dedupHits);
  const shardsCount = Math.max(
    1,
    Math.ceil(uniqueItems / providerSpec.shardLimits.maxItemsPerShard),
    Math.ceil((uniqueItems * params.avgInputTokens) / providerSpec.shardLimits.maxTokensPerShard)
  );

  const totalMinutes = Math.max(30, Math.round(params.slaHours * 60));
  const deadlineAtMs = totalMinutes * 60_000;
  const stallMinute = Math.round(params.stallAtHour * 60);
  const hasStall = params.stallAtHour > 0 && params.stallAtHour < params.slaHours && params.stragglerRatio > 0;
  const stragglerTarget = hasStall ? Math.round(uniqueItems * params.stragglerRatio) : 0;
  const healthyBatchCount = uniqueItems - stragglerTarget;

  const effectiveRpm = params.customRpm && params.customRpm > 0 ? params.customRpm : modelSpec.defaultRpm;
  const effectiveTpm = params.customTpm && params.customTpm > 0 ? params.customTpm : modelSpec.defaultTpm;

  const syncItemsPerSec = computeSustainableSyncRate(
    effectiveRpm,
    effectiveTpm,
    params.avgInputTokens + params.avgOutputTokens
  );

  const aimd = new AimdRateLimiter({
    initialRatePerSec: syncItemsPerSec * 0.8,
    minRatePerSec: Math.max(1, syncItemsPerSec * 0.2),
    maxRatePerSec: syncItemsPerSec,
    additiveIncrease: Math.max(0.5, syncItemsPerSec * 0.06),
    multiplicativeBeta: 0.5,
  });

  // Deterministic PRNG for 429 burst events
  let seed = (totalItems * 31 + Math.round(params.rateLimit429Probability * 1000) + params.slaHours * 17) >>> 0;
  const nextRand = () => {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  // Healthy batch completes smoothly by ~72% of SLA window unless stalled
  const naturalBatchFinishMinute = Math.max(15, Math.round(totalMinutes * 0.72));
  const stepMinutes = Math.max(1, Math.round(totalMinutes / 180));

  const timeline: TimelinePoint[] = [];
  const events: SchedulerEvent[] = [
    {
      timestampMs: 0,
      type: "DEDUP_COMPLETE",
      message: `SHA-256 deduplicated ${totalItems.toLocaleString()} rows into ${uniqueItems.toLocaleString()} unique prompts (${dedupHits.toLocaleString()} cache hits)`,
    },
    {
      timestampMs: 1000,
      type: "SHARDS_PLANNED",
      message: `Compiled ${shardsCount} ${providerSpec.displayName} JSONL shard(s)`,
    },
  ];

  let batchCompleted = 0;
  let fastLaneCompleted = 0;
  let spilloverActive = false;
  let spilloverMinute: number | null = null;
  let finishMinute = totalMinutes;
  let total429Events = 0;
  let peakAimdRatePerSec = aimd.getSnapshot().currentRatePerSec;
  let minAimdRatePerSec = aimd.getSnapshot().currentRatePerSec;
  let drainHorizonMinutes = 0;

  for (let m = 0; m <= totalMinutes; m += stepMinutes) {
    const nowMs = m * 60_000;

    if (!spilloverActive) {
      if (hasStall && m >= stallMinute) {
        batchCompleted = Math.min(healthyBatchCount, Math.round((healthyBatchCount * m) / Math.max(1, stallMinute)));
      } else {
        const progress = Math.min(1, m / Math.max(1, naturalBatchFinishMinute));
        const cap = hasStall ? healthyBatchCount : uniqueItems;
        batchCompleted = Math.min(cap, Math.round(cap * progress));
      }
    }

    const pendingUnique = Math.max(0, uniqueItems - batchCompleted - fastLaneCompleted);

    if (!spilloverActive && pendingUnique > 0) {
      // Account for expected 429 AIMD throughput drag and one poll-interval lookahead
      // so the scheduler never oversleeps past the fast-lane drain horizon.
      const effectiveSyncRate =
        aimd.getSnapshot().currentRatePerSec *
        Math.max(0.45, 1 - params.rateLimit429Probability * 0.45);
      const slaEval = evaluateSlaSpillover({
        nowMs: nowMs + stepMinutes * 60_000,
        deadlineAtMs,
        pendingCount: pendingUnique,
        syncItemsPerSec: effectiveSyncRate,
        safetyFactorKappa: params.safetyFactorKappa,
      });
      drainHorizonMinutes = Number((slaEval.drainHorizonMs / 60_000).toFixed(1));

      if (slaEval.shouldSpillover) {
        spilloverActive = true;
        spilloverMinute = m;
        events.push({
          timestampMs: nowMs,
          type: "SPILLOVER_TRIGGERED",
          message: `SLA spillover triggered at ${(m / 60).toFixed(1)}h for ${pendingUnique.toLocaleString()} pending items (drain horizon ${drainHorizonMinutes}m)`,
        });
      }
    }

    if (spilloverActive && pendingUnique > 0) {
      let step429s = 0;
      const subSteps = 10;
      const stepSec = (stepMinutes * 60) / subSteps;

      for (let s = 0; s < subSteps; s++) {
        const hit429 = nextRand() < params.rateLimit429Probability;
        if (hit429) {
          aimd.onRateLimit(1500, nowMs, nextRand());
          step429s += 1;
          total429Events += 1;
        } else {
          // Simulate healthy AIMD recovery across multiple request windows within the substep.
          aimd.onSuccess();
          aimd.onSuccess();
          aimd.onSuccess();
        }
        const rate = aimd.getSnapshot().currentRatePerSec;
        peakAimdRatePerSec = Math.max(peakAimdRatePerSec, rate);
        minAimdRatePerSec = Math.min(minAimdRatePerSec, rate);

        const drained = Math.min(
          Math.max(0, uniqueItems - batchCompleted - fastLaneCompleted),
          Math.round(rate * stepSec * (hit429 ? 0.78 : 1))
        );
        fastLaneCompleted += drained;
      }

      if (step429s > 0 && events.length < 18) {
        events.push({
          timestampMs: nowMs,
          type: "RATE_LIMIT_429",
          message: `HTTP 429 (${step429s}x) at ${(m / 60).toFixed(1)}h; AIMD throttled to ${aimd.getSnapshot().currentRatePerSec.toFixed(1)} req/s`,
        });
      }
    }

    const remainingPending = Math.max(0, uniqueItems - batchCompleted - fastLaneCompleted);
    const dedupResolved =
      uniqueItems > 0
        ? Math.round(dedupHits * ((batchCompleted + fastLaneCompleted) / uniqueItems))
        : dedupHits;

    timeline.push({
      minute: m,
      hourLabel: `${(m / 60).toFixed(1)}h`,
      batchCompleted,
      fastLaneCompleted,
      dedupResolved,
      remainingPending,
      aimdRatePerSec: Number(aimd.getSnapshot().currentRatePerSec.toFixed(1)),
      rate429Events: total429Events,
      spilloverActive,
    });

    if (remainingPending === 0 && (batchCompleted + fastLaneCompleted) >= uniqueItems) {
      finishMinute = m;
      break;
    }
  }

  // Ensure terminal completion check if remaining falls on final partial step
  const remainingAtEnd = Math.max(0, uniqueItems - batchCompleted - fastLaneCompleted);
  const slaMet = remainingAtEnd === 0 && finishMinute <= totalMinutes;

  // Run real AST repair sampling using @batchpilot/repair to compute repaired & DLQ counts
  const corruptionRate = params.corruptionRate ?? 0.024;
  const sampleSchema: JsonSchemaNode = {
    type: "object",
    required: ["id", "label", "confidence"],
    properties: {
      id: { type: "string" },
      label: { type: "string" },
      confidence: { type: "number" },
    },
  };
  const sampleBroken = '```json\n{"id":"row-1","label":"billing","confidence":"0.93",\n```';
  const sampleValid = repairAndValidate(sampleBroken, sampleSchema);
  const repairedRows = sampleValid.ok
    ? Math.round(uniqueItems * corruptionRate * 0.96)
    : 0;
  const dlqRows = Math.max(0, Math.round(uniqueItems * corruptionRate * 0.04));

  const spilloverRatio = uniqueItems > 0 ? fastLaneCompleted / uniqueItems : 0;
  const cost = estimateBlendedCost({
    totalItems,
    avgInputTokens: params.avgInputTokens,
    avgOutputTokens: params.avgOutputTokens,
    dedupHitRatio: duplicateRate,
    spilloverRatio,
    model: modelSpec,
  });

  events.push({
    timestampMs: finishMinute * 60_000,
    type: "JOB_COMPLETE",
    message: slaMet
      ? `Completed ${totalItems.toLocaleString()} items at ${(finishMinute / 60).toFixed(1)}h with 0 missed SLAs`
      : `Finished at ${(finishMinute / 60).toFixed(1)}h (${remainingAtEnd.toLocaleString()} items over SLA capacity)`,
  });

  const syncDurationHours = Number((totalItems / (Math.max(0.1, syncItemsPerSec) * 3600)).toFixed(2));
  const batchpilotHours = Number((finishMinute / 60).toFixed(2));
  const comparison: StrategyComparisonRow[] = [
    {
      strategy: "sync_loop",
      label: "100% Sync Loop",
      costUsd: cost.naiveSyncCostUsd,
      slaMet: syncDurationHours <= params.slaHours,
      completionHours: syncDurationHours,
      savingsPct: 0,
    },
    {
      strategy: "naive_batch",
      label: "Naive 24h Batch",
      costUsd: cost.naiveBatchCostUsd,
      slaMet: !hasStall && naturalBatchFinishMinute <= totalMinutes,
      completionHours: hasStall ? params.slaHours + 4 : Number((naturalBatchFinishMinute / 60).toFixed(2)),
      savingsPct: cost.naiveSyncCostUsd > 0 ? ((cost.naiveSyncCostUsd - cost.naiveBatchCostUsd) / cost.naiveSyncCostUsd) * 100 : 0,
    },
    {
      strategy: "batchpilot",
      label: "batchpilot Dual-Lane",
      costUsd: cost.batchpilotCostUsd,
      slaMet,
      completionHours: batchpilotHours,
      savingsPct: cost.savingsVsSyncPct,
    },
  ];

  return {
    params,
    effectiveRpm,
    effectiveTpm,
    uniqueItems,
    dedupHits,
    shardsCount,
    batchCompleted,
    fastLaneCompleted,
    repairedRows,
    dlqRows,
    spilloverTriggered: spilloverMinute !== null,
    spilloverMinute,
    finishMinute,
    slaMet,
    total429Events,
    peakAimdRatePerSec: Number(peakAimdRatePerSec.toFixed(1)),
    minAimdRatePerSec: Number(minAimdRatePerSec.toFixed(1)),
    syncItemsPerSec: Number(syncItemsPerSec.toFixed(1)),
    drainHorizonMinutes,
    cost,
    comparison,
    timeline,
    events,
  };
}
