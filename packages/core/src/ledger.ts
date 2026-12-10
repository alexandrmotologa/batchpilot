import type {
  BatchProviderName,
  DeduplicationResult,
  ItemState,
  JobLedgerSnapshot,
  LedgerItemRecord,
} from "./types.js";

export interface LedgerStore {
  initialize(
    jobId: string,
    provider: BatchProviderName,
    model: string,
    deadlineAtMs: number,
    dedup: DeduplicationResult,
    nowMs?: number
  ): Promise<JobLedgerSnapshot>;
  getSnapshot(): JobLedgerSnapshot;
  markBatchSubmitted(customIds: string[], shardId: string, nowMs?: number): Promise<void>;
  markSpilledToSync(customIds: string[], nowMs?: number): Promise<void>;
  markCompleted(
    customId: string,
    lane: "BATCH" | "FAST_SYNC",
    output: {
      rawOutput: string;
      parsedOutput: unknown;
      repaired: boolean;
      coercedFields: string[];
    },
    nowMs?: number
  ): Promise<void>;
  markDlqFailed(customId: string, lane: "BATCH" | "FAST_SYNC", error: string, rawOutput?: string, nowMs?: number): Promise<void>;
  markSpilloverTriggered(nowMs?: number): Promise<void>;
  getPendingUniqueIds(): string[];
  getCompletedUniqueIds(): string[];
  isFinished(): boolean;
}

const TERMINAL_STATES = new Set<ItemState>(["COMPLETED", "REPAIRED", "DLQ_FAILED", "DEDUP_HIT"]);

export class MemoryLedgerStore implements LedgerStore {
  protected snapshot: JobLedgerSnapshot;
  protected duplicateToCanonical: Record<string, string> = {};
  protected canonicalToDuplicates = new Map<string, string[]>();

  constructor(existingSnapshot?: JobLedgerSnapshot) {
    this.snapshot = existingSnapshot ?? {
      jobId: "uninitialized",
      provider: "openai",
      model: "",
      createdAtMs: 0,
      updatedAtMs: 0,
      deadlineAtMs: 0,
      items: {},
    };
    if (existingSnapshot) {
      this.rebuildDuplicateIndex();
    }
  }

  protected rebuildDuplicateIndex(): void {
    this.duplicateToCanonical = {};
    this.canonicalToDuplicates.clear();
    for (const record of Object.values(this.snapshot.items)) {
      if (record.customId !== record.canonicalId) {
        this.duplicateToCanonical[record.customId] = record.canonicalId;
        const list = this.canonicalToDuplicates.get(record.canonicalId) ?? [];
        list.push(record.customId);
        this.canonicalToDuplicates.set(record.canonicalId, list);
      }
    }
  }

  async initialize(
    jobId: string,
    provider: BatchProviderName,
    model: string,
    deadlineAtMs: number,
    dedup: DeduplicationResult,
    nowMs: number = Date.now()
  ): Promise<JobLedgerSnapshot> {
    if (this.snapshot.jobId === jobId && Object.keys(this.snapshot.items).length > 0) {
      // Idempotent resume: preserve already completed/repaired items.
      this.snapshot.deadlineAtMs = deadlineAtMs;
      this.snapshot.updatedAtMs = nowMs;
      this.rebuildDuplicateIndex();
      return this.getSnapshot();
    }

    const items: Record<string, LedgerItemRecord> = {};
    this.duplicateToCanonical = { ...dedup.duplicateToCanonicalId };
    this.canonicalToDuplicates.clear();

    for (const entry of dedup.uniqueItems) {
      const id = entry.item.customId;
      items[id] = {
        customId: id,
        canonicalId: id,
        contentHash: entry.contentHash,
        state: "QUEUED",
        lane: "NONE",
        attempts: 0,
        repaired: false,
        coercedFields: [],
        updatedAtMs: nowMs,
      };
      this.canonicalToDuplicates.set(id, [...entry.duplicateCustomIds]);

      for (const dupId of entry.duplicateCustomIds) {
        items[dupId] = {
          customId: dupId,
          canonicalId: id,
          contentHash: entry.contentHash,
          state: "QUEUED",
          lane: "DEDUP",
          attempts: 0,
          repaired: false,
          coercedFields: [],
          updatedAtMs: nowMs,
        };
      }
    }

    this.snapshot = {
      jobId,
      provider,
      model,
      createdAtMs: nowMs,
      updatedAtMs: nowMs,
      deadlineAtMs,
      items,
    };

    await this.persist();
    return this.getSnapshot();
  }

  getSnapshot(): JobLedgerSnapshot {
    return structuredClone(this.snapshot);
  }

  async markBatchSubmitted(customIds: string[], shardId: string, nowMs: number = Date.now()): Promise<void> {
    for (const id of customIds) {
      const rec = this.snapshot.items[id];
      if (!rec || TERMINAL_STATES.has(rec.state)) continue;
      rec.state = "BATCH_SUBMITTED";
      rec.lane = "BATCH";
      rec.shardId = shardId;
      rec.attempts += 1;
      rec.updatedAtMs = nowMs;
    }
    this.snapshot.updatedAtMs = nowMs;
    await this.persist();
  }

  async markSpilledToSync(customIds: string[], nowMs: number = Date.now()): Promise<void> {
    for (const id of customIds) {
      const rec = this.snapshot.items[id];
      if (!rec || TERMINAL_STATES.has(rec.state)) continue;
      rec.state = "SPILLED_TO_SYNC";
      rec.lane = "FAST_SYNC";
      rec.updatedAtMs = nowMs;
    }
    this.snapshot.updatedAtMs = nowMs;
    await this.persist();
  }

  async markCompleted(
    customId: string,
    lane: "BATCH" | "FAST_SYNC",
    output: {
      rawOutput: string;
      parsedOutput: unknown;
      repaired: boolean;
      coercedFields: string[];
    },
    nowMs: number = Date.now()
  ): Promise<void> {
    const rec = this.snapshot.items[customId];
    if (!rec) return;
    if (TERMINAL_STATES.has(rec.state)) return;

    rec.state = output.repaired ? "REPAIRED" : "COMPLETED";
    rec.lane = lane;
    rec.repaired = output.repaired;
    rec.coercedFields = [...output.coercedFields];
    rec.rawOutput = output.rawOutput;
    rec.parsedOutput = output.parsedOutput;
    rec.error = undefined;
    rec.attempts += 1;
    rec.updatedAtMs = nowMs;

    const dupIds = this.canonicalToDuplicates.get(customId) ?? [];
    for (const dupId of dupIds) {
      const dupRec = this.snapshot.items[dupId];
      if (!dupRec || TERMINAL_STATES.has(dupRec.state)) continue;
      dupRec.state = "DEDUP_HIT";
      dupRec.lane = "DEDUP";
      dupRec.repaired = output.repaired;
      dupRec.coercedFields = [...output.coercedFields];
      dupRec.parsedOutput = output.parsedOutput;
      dupRec.updatedAtMs = nowMs;
    }

    this.snapshot.updatedAtMs = nowMs;
    await this.persist();
  }

  async markDlqFailed(
    customId: string,
    lane: "BATCH" | "FAST_SYNC",
    error: string,
    rawOutput?: string,
    nowMs: number = Date.now()
  ): Promise<void> {
    const rec = this.snapshot.items[customId];
    if (!rec) return;
    if (TERMINAL_STATES.has(rec.state)) return;

    rec.state = "DLQ_FAILED";
    rec.lane = lane;
    rec.error = error;
    rec.rawOutput = rawOutput;
    rec.attempts += 1;
    rec.updatedAtMs = nowMs;

    const dupIds = this.canonicalToDuplicates.get(customId) ?? [];
    for (const dupId of dupIds) {
      const dupRec = this.snapshot.items[dupId];
      if (!dupRec || TERMINAL_STATES.has(dupRec.state)) continue;
      dupRec.state = "DLQ_FAILED";
      dupRec.lane = "DEDUP";
      dupRec.error = `Canonical item ${customId} failed: ${error}`;
      dupRec.updatedAtMs = nowMs;
    }

    this.snapshot.updatedAtMs = nowMs;
    await this.persist();
  }

  async markSpilloverTriggered(nowMs: number = Date.now()): Promise<void> {
    if (!this.snapshot.spilloverTriggeredAtMs) {
      this.snapshot.spilloverTriggeredAtMs = nowMs;
      this.snapshot.updatedAtMs = nowMs;
      await this.persist();
    }
  }

  getPendingUniqueIds(): string[] {
    return Object.values(this.snapshot.items)
      .filter((r) => r.customId === r.canonicalId && !TERMINAL_STATES.has(r.state))
      .map((r) => r.customId);
  }

  getCompletedUniqueIds(): string[] {
    return Object.values(this.snapshot.items)
      .filter((r) => r.customId === r.canonicalId && TERMINAL_STATES.has(r.state))
      .map((r) => r.customId);
  }

  isFinished(): boolean {
    return this.getPendingUniqueIds().length === 0;
  }

  protected async persist(): Promise<void> {
    // In-memory store does not write to disk.
  }
}
