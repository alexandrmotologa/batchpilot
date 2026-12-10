import { estimateItemInputTokens, utf8ByteLength } from "./tokens.js";
import type {
  BatchRequestItem,
  DeduplicatedItem,
  PlannedShard,
  ShardLimits,
  ShardPlan,
} from "./types.js";

export class ShardOversizeError extends Error {
  constructor(customId: string, bytes: number, maxBytes: number, tokens: number, maxTokens: number) {
    super(
      `Item "${customId}" (${bytes} bytes, ${tokens} tokens) exceeds shard limits (${maxBytes} bytes, ${maxTokens} tokens).`
    );
    this.name = "ShardOversizeError";
  }
}

export type ItemByteEstimator = (item: BatchRequestItem) => number;

function defaultByteEstimator(item: BatchRequestItem): number {
  // Approximate JSONL envelope overhead alongside prompt + schema bytes.
  return utf8ByteLength(JSON.stringify(item)) + 96;
}

export function planShards(
  items: DeduplicatedItem[],
  limits: ShardLimits,
  byteEstimator: ItemByteEstimator = defaultByteEstimator
): ShardPlan {
  if (limits.maxItemsPerShard < 1 || limits.maxBytesPerShard < 1 || limits.maxTokensPerShard < 1) {
    throw new Error("Shard limits must all be positive integers.");
  }

  const shards: PlannedShard[] = [];
  let currentItems: DeduplicatedItem[] = [];
  let currentBytes = 0;
  let currentTokens = 0;

  let totalBytes = 0;
  let totalInputTokens = 0;

  const flushShard = () => {
    if (currentItems.length === 0) return;
    const shardIndex = shards.length;
    shards.push({
      shardIndex,
      shardId: `shard-${String(shardIndex + 1).padStart(4, "0")}`,
      items: currentItems,
      itemCount: currentItems.length,
      estimatedBytes: currentBytes,
      estimatedInputTokens: currentTokens,
    });
    currentItems = [];
    currentBytes = 0;
    currentTokens = 0;
  };

  for (const entry of items) {
    const itemBytes = byteEstimator(entry.item);
    const itemTokens = entry.estimatedInputTokens || estimateItemInputTokens(entry.item);

    if (itemBytes > limits.maxBytesPerShard || itemTokens > limits.maxTokensPerShard) {
      throw new ShardOversizeError(
        entry.item.customId,
        itemBytes,
        limits.maxBytesPerShard,
        itemTokens,
        limits.maxTokensPerShard
      );
    }

    const wouldExceedCount = currentItems.length + 1 > limits.maxItemsPerShard;
    const wouldExceedBytes = currentBytes + itemBytes > limits.maxBytesPerShard;
    const wouldExceedTokens = currentTokens + itemTokens > limits.maxTokensPerShard;

    if (currentItems.length > 0 && (wouldExceedCount || wouldExceedBytes || wouldExceedTokens)) {
      flushShard();
    }

    currentItems.push(entry);
    currentBytes += itemBytes;
    currentTokens += itemTokens;
    totalBytes += itemBytes;
    totalInputTokens += itemTokens;
  }

  flushShard();

  return {
    shards,
    totalShards: shards.length,
    totalUniqueItems: items.length,
    totalBytes,
    totalInputTokens,
  };
}
