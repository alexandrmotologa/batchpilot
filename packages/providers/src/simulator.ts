import type { BatchProviderName, BatchRequestItem, PlannedShard } from "@batchpilot/core";
import type {
  BatchItemOutcome,
  BatchPollResult,
  BatchProviderAdapter,
  BatchSubmissionResult,
  SyncExecutionResult,
} from "./adapters.js";

export interface SimulationProfile {
  provider: BatchProviderName;
  seed?: number;
  /** Simulated duration for a healthy batch completion when not stalled (ms). */
  healthyBatchDurationMs: number;
  /** Optional hour/offset (ms from job start) where Lane A stalls on remaining stragglers. */
  stallAtMs?: number;
  /** Fraction [0, 1] of items that stall on Lane A when stallAtMs is reached. */
  stragglerRatio?: number;
  /** Probability [0, 1] of HTTP 429 on sync fast-lane requests. */
  rateLimit429Probability?: number;
  /** Retry-After returned on simulated 429 responses (ms). */
  retryAfterMs?: number;
  /** Fraction [0, 1] of outputs emitted with recoverable partial/broken JSON. */
  corruptionRate?: number;
  /** Fraction [0, 1] of outputs emitted as genuinely unrecoverable prose (routed to DLQ). */
  unrecoverableRate?: number;
  /** Custom clock reader so tests and fast simulations use virtual time without waiting. */
  nowMs?: () => number;
}

function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state += 0x6d2b79f5;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface SimulatedBatchState {
  batchId: string;
  submittedAtMs: number;
  itemIds: string[];
  itemsById: Map<string, BatchRequestItem>;
  deliveredIds: Set<string>;
  cancelled: boolean;
}

export class SimulatedBatchProvider implements BatchProviderAdapter {
  readonly provider: BatchProviderName;
  private readonly profile: Required<Omit<SimulationProfile, "stallAtMs">> & {
    stallAtMs?: number;
  };
  private readonly rng: () => number;
  private readonly batches = new Map<string, SimulatedBatchState>();
  private batchCounter = 0;

  constructor(profile: SimulationProfile) {
    this.provider = profile.provider;
    this.profile = {
      provider: profile.provider,
      seed: profile.seed ?? 42,
      healthyBatchDurationMs: profile.healthyBatchDurationMs,
      stallAtMs: profile.stallAtMs,
      stragglerRatio: profile.stragglerRatio ?? 0.35,
      rateLimit429Probability: profile.rateLimit429Probability ?? 0.12,
      retryAfterMs: profile.retryAfterMs ?? 500,
      corruptionRate: profile.corruptionRate ?? 0.04,
      unrecoverableRate: profile.unrecoverableRate ?? 0.005,
      nowMs: profile.nowMs ?? (() => Date.now()),
    };
    this.rng = createRng(this.profile.seed);
  }

  async submitBatchShard(shard: PlannedShard): Promise<BatchSubmissionResult> {
    this.batchCounter += 1;
    const batchId = `sim-${this.provider}-batch-${String(this.batchCounter).padStart(3, "0")}`;
    const itemsById = new Map<string, BatchRequestItem>();
    const submittedIds: string[] = [];

    for (const entry of shard.items) {
      itemsById.set(entry.item.customId, entry.item);
      submittedIds.push(entry.item.customId);
    }

    this.batches.set(batchId, {
      batchId,
      submittedAtMs: this.profile.nowMs(),
      itemIds: submittedIds,
      itemsById,
      deliveredIds: new Set<string>(),
      cancelled: false,
    });

    return {
      batchId,
      shardId: shard.shardId,
      status: "in_progress",
      submittedIds,
    };
  }

  async pollBatch(batchId: string): Promise<BatchPollResult> {
    const state = this.batches.get(batchId);
    if (!state) {
      throw new Error(`Unknown simulated batchId: ${batchId}`);
    }
    if (state.cancelled) {
      return {
        batchId,
        status: "cancelled",
        completedOutcomes: [],
        pendingIds: state.itemIds.filter((id) => !state.deliveredIds.has(id)),
      };
    }

    const now = this.profile.nowMs();
    const elapsed = Math.max(0, now - state.submittedAtMs);
    const total = state.itemIds.length;
    const nonStragglerCount = Math.round(total * (1 - this.profile.stragglerRatio));

    let targetDoneCount: number;
    if (this.profile.stallAtMs !== undefined && elapsed >= this.profile.stallAtMs) {
      // Provider batch stalls on stragglers once stallAtMs is reached.
      targetDoneCount = nonStragglerCount;
    } else {
      const progress = Math.min(1, elapsed / Math.max(1, this.profile.healthyBatchDurationMs));
      const maxBeforeStall =
        this.profile.stallAtMs !== undefined ? nonStragglerCount : total;
      targetDoneCount = Math.min(maxBeforeStall, Math.floor(total * progress));
    }

    const completedOutcomes: BatchItemOutcome[] = [];
    for (let i = 0; i < targetDoneCount; i++) {
      const id = state.itemIds[i];
      if (state.deliveredIds.has(id)) continue;
      state.deliveredIds.add(id);
      const item = state.itemsById.get(id)!;
      completedOutcomes.push({
        customId: id,
        ok: true,
        rawOutput: this.synthesizeOutput(item),
      });
    }

    const pendingIds = state.itemIds.filter((id) => !state.deliveredIds.has(id));
    const status = pendingIds.length === 0 ? "completed" : "in_progress";

    return {
      batchId,
      status,
      completedOutcomes,
      pendingIds,
    };
  }

  async cancelBatch(batchId: string): Promise<void> {
    const state = this.batches.get(batchId);
    if (state) {
      state.cancelled = true;
    }
  }

  async executeSyncFastLane(item: BatchRequestItem): Promise<SyncExecutionResult> {
    const roll = this.rng();
    if (roll < this.profile.rateLimit429Probability) {
      return {
        customId: item.customId,
        ok: false,
        statusCode: 429,
        retryAfterMs: this.profile.retryAfterMs,
        error: "Simulated HTTP 429 rate limit",
      };
    }

    return {
      customId: item.customId,
      ok: true,
      statusCode: 200,
      rawOutput: this.synthesizeOutput(item),
    };
  }

  private synthesizeOutput(item: BatchRequestItem): string {
    const roll = this.rng();
    const basePayload = {
      ticket_id: item.customId,
      priority: "p1",
      category: "data_pipeline",
      needs_escalation: true,
      confidence: 0.94,
      summary: `Processed ${item.customId}`,
    };

    if (roll < this.profile.unrecoverableRate) {
      return "Unable to produce structured JSON because input payload lacked required context.";
    }

    if (roll < this.profile.unrecoverableRate + this.profile.corruptionRate) {
      const mode = Math.floor(this.rng() * 4);
      if (mode === 0) {
        return `\`\`\`json\n${JSON.stringify({
          ...basePayload,
          needs_escalation: "true",
          confidence: "0.94",
        })}\n\`\`\``;
      }
      if (mode === 1) {
        // Truncated right before closing brace with trailing comma
        return `{"ticket_id":"${item.customId}","priority":"p1","category":"data_pipeline","needs_escalation":true,"confidence":0.94,`;
      }
      if (mode === 2) {
        // Dangling incomplete key
        return `{"ticket_id":"${item.customId}","priority":"p1","category":"data_pipeline","needs_escalation":true,"confidence":0.94,"summary":`;
      }
      return `Here is the result:\n{"ticket_id":"${item.customId}","priority":"p1","category":"data_pipeline","needs_escalation":"true","confidence":"0.94","summary":"Processed ${item.customId}"}`;
    }

    return JSON.stringify(basePayload);
  }
}
