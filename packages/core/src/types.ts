export type BatchProviderName = "openai" | "anthropic" | "gemini";

export type ItemState =
  | "QUEUED"
  | "DEDUP_HIT"
  | "BATCH_SUBMITTED"
  | "SPILLED_TO_SYNC"
  | "REPAIRED"
  | "COMPLETED"
  | "DLQ_FAILED";

export interface BatchRequestItem {
  customId: string;
  userInput: string;
  systemPrompt?: string;
  model: string;
  provider: BatchProviderName;
  temperature?: number;
  maxTokens?: number;
  jsonSchema?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
}

export interface DeduplicatedItem {
  item: BatchRequestItem;
  contentHash: string;
  estimatedInputTokens: number;
  estimatedOutputTokens: number;
  duplicateCustomIds: string[];
}

export interface DedupStats {
  totalSubmitted: number;
  uniqueCount: number;
  duplicateHits: number;
  dedupHitRatio: number;
  savedInputTokens: number;
}

export interface DeduplicationResult {
  uniqueItems: DeduplicatedItem[];
  duplicateToCanonicalId: Record<string, string>;
  hashToCanonicalId: Record<string, string>;
  stats: DedupStats;
}

export interface ShardLimits {
  maxItemsPerShard: number;
  maxBytesPerShard: number;
  maxTokensPerShard: number;
}

export interface PlannedShard {
  shardIndex: number;
  shardId: string;
  items: DeduplicatedItem[];
  itemCount: number;
  estimatedBytes: number;
  estimatedInputTokens: number;
}

export interface ShardPlan {
  shards: PlannedShard[];
  totalShards: number;
  totalUniqueItems: number;
  totalBytes: number;
  totalInputTokens: number;
}

export interface LedgerItemRecord {
  customId: string;
  canonicalId: string;
  contentHash: string;
  state: ItemState;
  lane: "DEDUP" | "BATCH" | "FAST_SYNC" | "NONE";
  shardId?: string;
  attempts: number;
  repaired: boolean;
  coercedFields: string[];
  rawOutput?: string;
  parsedOutput?: unknown;
  error?: string;
  updatedAtMs: number;
}

export interface JobLedgerSnapshot {
  jobId: string;
  provider: BatchProviderName;
  model: string;
  createdAtMs: number;
  updatedAtMs: number;
  deadlineAtMs: number;
  spilloverTriggeredAtMs?: number;
  items: Record<string, LedgerItemRecord>;
}
