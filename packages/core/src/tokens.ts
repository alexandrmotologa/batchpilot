import type { BatchRequestItem } from "./types.js";

const encoder = new TextEncoder();

export function utf8ByteLength(text: string): number {
  return encoder.encode(text).length;
}

/**
 * Estimates BPE token count deterministically without native tokenizer binaries.
 * Accounts for punctuation density, whitespace boundaries, and JSON structural tokens.
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  const trimmed = text.trim();
  if (!trimmed) return 0;

  const byteLen = utf8ByteLength(trimmed);
  const punctuationMatches = trimmed.match(/[{}\[\]":,./\\\-_=+<>!?@#$%^&*()]/g);
  const punctCount = punctuationMatches ? punctuationMatches.length : 0;

  // English prose averages ~4 bytes/token; JSON/code punctuation increases token density.
  const baseEstimate = Math.ceil(byteLen / 3.8);
  const punctBonus = Math.ceil(punctCount * 0.25);
  return Math.max(1, baseEstimate + punctBonus);
}

export function estimateItemInputTokens(item: BatchRequestItem): number {
  const systemTokens = item.systemPrompt ? estimateTokens(item.systemPrompt) : 0;
  const userTokens = estimateTokens(item.userInput);
  const schemaTokens = item.jsonSchema ? estimateTokens(JSON.stringify(item.jsonSchema)) : 0;
  // Chat envelope overhead per message/request.
  return 16 + systemTokens + userTokens + schemaTokens;
}

export function estimateItemOutputTokens(item: BatchRequestItem): number {
  if (item.maxTokens && item.maxTokens > 0) {
    return Math.min(item.maxTokens, Math.max(96, Math.round(item.maxTokens * 0.45)));
  }
  return 180;
}
