import { sha256Hex } from "./sha256.js";
import { estimateItemInputTokens, estimateItemOutputTokens } from "./tokens.js";
import type {
  BatchRequestItem,
  DeduplicatedItem,
  DeduplicationResult,
} from "./types.js";

export function normalizePromptText(text: string): string {
  return text
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  const entries = keys
    .filter((k) => obj[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`);
  return `{${entries.join(",")}}`;
}

export function canonicalizeRequest(item: BatchRequestItem): string {
  return stableStringify({
    provider: item.provider,
    model: item.model.trim(),
    systemPrompt: normalizePromptText(item.systemPrompt ?? ""),
    userInput: normalizePromptText(item.userInput),
    temperature: item.temperature ?? 0,
    maxTokens: item.maxTokens ?? null,
    jsonSchema: item.jsonSchema ?? null,
  });
}

export function computeRequestHash(item: BatchRequestItem): string {
  return sha256Hex(canonicalizeRequest(item));
}

export function deduplicateItems(items: BatchRequestItem[]): DeduplicationResult {
  const hashToEntry = new Map<string, DeduplicatedItem>();
  const hashToCanonicalId: Record<string, string> = {};
  const duplicateToCanonicalId: Record<string, string> = {};
  const uniqueItems: DeduplicatedItem[] = [];

  let duplicateHits = 0;
  let savedInputTokens = 0;

  for (const item of items) {
    const contentHash = computeRequestHash(item);
    const existing = hashToEntry.get(contentHash);
    const estIn = estimateItemInputTokens(item);

    if (existing) {
      duplicateHits += 1;
      savedInputTokens += estIn;
      existing.duplicateCustomIds.push(item.customId);
      duplicateToCanonicalId[item.customId] = existing.item.customId;
      continue;
    }

    const entry: DeduplicatedItem = {
      item,
      contentHash,
      estimatedInputTokens: estIn,
      estimatedOutputTokens: estimateItemOutputTokens(item),
      duplicateCustomIds: [],
    };
    hashToEntry.set(contentHash, entry);
    hashToCanonicalId[contentHash] = item.customId;
    uniqueItems.push(entry);
  }

  const totalSubmitted = items.length;
  const uniqueCount = uniqueItems.length;
  const dedupHitRatio = totalSubmitted > 0 ? duplicateHits / totalSubmitted : 0;

  return {
    uniqueItems,
    duplicateToCanonicalId,
    hashToCanonicalId,
    stats: {
      totalSubmitted,
      uniqueCount,
      duplicateHits,
      dedupHitRatio,
      savedInputTokens,
    },
  };
}
