import { describe, expect, it } from "vitest";
import { type BatchRequestItem, MemoryLedgerStore } from "@batchpilot/core";
import { SimulatedBatchProvider } from "@batchpilot/providers";
import { type JsonSchemaNode } from "@batchpilot/repair";
import {
  AimdRateLimiter,
  computeSustainableSyncRate,
  DualLaneScheduler,
  evaluateSlaSpillover,
  runScaledSlaSimulation,
} from "@batchpilot/scheduler";

const schema: JsonSchemaNode = {
  type: "object",
  required: ["ticket_id", "priority", "category", "needs_escalation", "confidence"],
  properties: {
    ticket_id: { type: "string" },
    priority: { type: "string" },
    category: { type: "string" },
    needs_escalation: { type: "boolean" },
    confidence: { type: "number" },
    summary: { type: "string" },
  },
};

describe("@batchpilot/scheduler", () => {
  it("applies AIMD multiplicative decrease on 429 and additive increase on success", () => {
    const limiter = new AimdRateLimiter({
      initialRatePerSec: 20,
      minRatePerSec: 2,
      maxRatePerSec: 40,
      additiveIncrease: 1,
      multiplicativeBeta: 0.5,
      jitterRatio: 0,
    });

    const waitMs = limiter.onRateLimit(1200, 10_000, 0);
    expect(waitMs).toBe(1200);
    expect(limiter.getSnapshot().currentRatePerSec).toBe(10);
    expect(limiter.getSnapshot().total429Responses).toBe(1);
    expect(limiter.getDelayBeforeDispatchMs(10_500)).toBe(700);

    limiter.onSuccess();
    limiter.onSuccess();
    expect(limiter.getSnapshot().currentRatePerSec).toBe(12);
  });

  it("triggers SLA spillover precisely when t + T_drain(t) >= T_deadline", () => {
    const vSync = computeSustainableSyncRate(600, 600_000, 500);
    // 600/60 = 10 req/s; 600_000 / (500 * 60) = 20 req/s => min = 10 req/s
    expect(vSync).toBe(10);

    const early = evaluateSlaSpillover({
      nowMs: 100_000,
      deadlineAtMs: 300_000,
      pendingCount: 1000, // drain = 100s * 1.1 = 110s => 210_000 < 300_000
      syncItemsPerSec: vSync,
      safetyFactorKappa: 0.1,
    });
    expect(early.shouldSpillover).toBe(false);

    const late = evaluateSlaSpillover({
      nowMs: 195_000,
      deadlineAtMs: 300_000,
      pendingCount: 1000, // 195s + 110s = 305s >= 300s
      syncItemsPerSec: vSync,
      safetyFactorKappa: 0.1,
    });
    expect(late.shouldSpillover).toBe(true);
  });

  it("orchestrates dedup, stalled batch spillover, 429 AIMD recovery, and AST repair end-to-end", async () => {
    const items: BatchRequestItem[] = Array.from({ length: 40 }, (_, i) => ({
      customId: `TKT-${i + 1}`,
      provider: "openai",
      model: "gpt-4o-mini",
      systemPrompt: "Classify ticket",
      // Make every 4th item a duplicate of item 0
      userInput: i % 4 === 0 ? "Repeated SSO 403 issue" : `Unique payload ${i}`,
    }));

    let virtualNow = 1_700_000_000_000;
    const slaMs = 24 * 3_600_000;
    const adapter = new SimulatedBatchProvider({
      provider: "openai",
      seed: 99,
      healthyBatchDurationMs: 16 * 3_600_000,
      stallAtMs: 18 * 3_600_000,
      stragglerRatio: 0.4,
      rateLimit429Probability: 0.25,
      retryAfterMs: 400,
      corruptionRate: 0.35,
      unrecoverableRate: 0,
      nowMs: () => virtualNow,
    });

    const ledger = new MemoryLedgerStore();
    const scheduler = new DualLaneScheduler();
    const res = await scheduler.run({
      jobId: "sim-e2e-1",
      provider: "openai",
      model: "gpt-4o-mini",
      items,
      adapter,
      ledger,
      schema,
      slaDurationMs: slaMs,
      pollIntervalMs: 3_600_000,
      rpmLimit: 300,
      tpmLimit: 300_000,
      virtualClock: {
        startAtMs: virtualNow,
        nowMs: () => virtualNow,
        advanceByMs: (ms) => {
          virtualNow += ms;
        },
      },
    });

    expect(res.counts.totalItems).toBe(40);
    expect(res.counts.dedupHits).toBe(9);
    expect(res.counts.uniqueItems).toBe(31);
    expect(res.spilloverTriggered).toBe(true);
    expect(res.counts.completedFastSync).toBeGreaterThan(0);
    expect(res.counts.completedBatch).toBeGreaterThan(0);
    expect(res.counts.repairedCount).toBeGreaterThan(0);
    expect(res.aimd.total429Responses).toBeGreaterThan(0);
    expect(res.slaMet).toBe(true);
    expect(res.counts.dlqCount).toBe(0);
  });

  it("simulates 500k enterprise scale with spillover and zero missed SLAs", () => {
    const sim = runScaledSlaSimulation({
      provider: "anthropic",
      model: "claude-3-5-haiku-latest",
      totalItems: 500_000,
      duplicateRate: 0.2,
      avgInputTokens: 450,
      avgOutputTokens: 160,
      slaHours: 24,
      stallAtHour: 18,
      stragglerRatio: 0.25,
      rateLimit429Probability: 0.15,
      safetyFactorKappa: 0.15,
      customRpm: 4_500,
      customTpm: 600_000,
    });

    expect(sim.uniqueItems).toBe(400_000);
    expect(sim.dedupHits).toBe(100_000);
    expect(sim.effectiveRpm).toBe(4_500);
    expect(sim.effectiveTpm).toBe(600_000);
    expect(sim.comparison).toHaveLength(3);
    expect(sim.comparison.find((c) => c.strategy === "naive_batch")?.slaMet).toBe(false);
    expect(sim.comparison.find((c) => c.strategy === "batchpilot")?.slaMet).toBe(true);
    expect(sim.spilloverTriggered).toBe(true);
    expect(sim.slaMet).toBe(true);
    expect(sim.total429Events).toBeGreaterThan(0);
    expect(sim.cost.savingsVsSyncPct).toBeGreaterThan(45);
    expect(sim.timeline.length).toBeGreaterThan(10);
  });
});
