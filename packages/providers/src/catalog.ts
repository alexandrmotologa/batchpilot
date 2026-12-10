import type { BatchProviderName, ShardLimits } from "@batchpilot/core";

export interface ModelPricingSpec {
  id: string;
  provider: BatchProviderName;
  label: string;
  syncInputPer1M: number;
  syncOutputPer1M: number;
  batchDiscount: number; // 0.50 = 50% off sync rates
  defaultRpm: number;
  defaultTpm: number;
  contextWindow: number;
}

export interface ProviderSpec {
  provider: BatchProviderName;
  displayName: string;
  batchEndpoint: string;
  syncEndpoint: string;
  shardLimits: ShardLimits;
  models: ModelPricingSpec[];
}

export const PROVIDER_CATALOG: Record<BatchProviderName, ProviderSpec> = {
  openai: {
    provider: "openai",
    displayName: "OpenAI Batch API",
    batchEndpoint: "https://api.openai.com/v1/batches",
    syncEndpoint: "https://api.openai.com/v1/chat/completions",
    shardLimits: {
      maxItemsPerShard: 50_000,
      maxBytesPerShard: 100 * 1024 * 1024, // 100 MB conservative safety cap (API allows 200 MB)
      maxTokensPerShard: 2_000_000,
    },
    models: [
      {
        id: "gpt-4o-mini",
        provider: "openai",
        label: "GPT-4o mini",
        syncInputPer1M: 0.15,
        syncOutputPer1M: 0.60,
        batchDiscount: 0.5,
        defaultRpm: 5_000,
        defaultTpm: 2_000_000,
        contextWindow: 128_000,
      },
      {
        id: "gpt-4o",
        provider: "openai",
        label: "GPT-4o",
        syncInputPer1M: 2.50,
        syncOutputPer1M: 10.00,
        batchDiscount: 0.5,
        defaultRpm: 5_000,
        defaultTpm: 1_000_000,
        contextWindow: 128_000,
      },
      {
        id: "o4-mini",
        provider: "openai",
        label: "o4-mini",
        syncInputPer1M: 1.10,
        syncOutputPer1M: 4.40,
        batchDiscount: 0.5,
        defaultRpm: 2_000,
        defaultTpm: 1_000_000,
        contextWindow: 200_000,
      },
    ],
  },
  anthropic: {
    provider: "anthropic",
    displayName: "Anthropic Message Batches",
    batchEndpoint: "https://api.anthropic.com/v1/messages/batches",
    syncEndpoint: "https://api.anthropic.com/v1/messages",
    shardLimits: {
      maxItemsPerShard: 50_000,
      maxBytesPerShard: 100 * 1024 * 1024,
      maxTokensPerShard: 2_500_000,
    },
    models: [
      {
        id: "claude-3-5-haiku-latest",
        provider: "anthropic",
        label: "Claude 3.5 Haiku",
        syncInputPer1M: 0.80,
        syncOutputPer1M: 4.00,
        batchDiscount: 0.5,
        defaultRpm: 4_000,
        defaultTpm: 400_000,
        contextWindow: 200_000,
      },
      {
        id: "claude-sonnet-4-20250514",
        provider: "anthropic",
        label: "Claude Sonnet 4",
        syncInputPer1M: 3.00,
        syncOutputPer1M: 15.00,
        batchDiscount: 0.5,
        defaultRpm: 2_000,
        defaultTpm: 200_000,
        contextWindow: 200_000,
      },
    ],
  },
  gemini: {
    provider: "gemini",
    displayName: "Google Gemini Batch API",
    batchEndpoint: "https://generativelanguage.googleapis.com/v1beta/models/{model}:batchGenerateContent",
    syncEndpoint: "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent",
    shardLimits: {
      maxItemsPerShard: 50_000,
      maxBytesPerShard: 100 * 1024 * 1024,
      maxTokensPerShard: 4_000_000,
    },
    models: [
      {
        id: "gemini-2.5-flash",
        provider: "gemini",
        label: "Gemini 2.5 Flash",
        syncInputPer1M: 0.30,
        syncOutputPer1M: 2.50,
        batchDiscount: 0.5,
        defaultRpm: 4_000,
        defaultTpm: 4_000_000,
        contextWindow: 1_000_000,
      },
      {
        id: "gemini-2.5-pro",
        provider: "gemini",
        label: "Gemini 2.5 Pro",
        syncInputPer1M: 1.25,
        syncOutputPer1M: 10.00,
        batchDiscount: 0.5,
        defaultRpm: 1_000,
        defaultTpm: 1_000_000,
        contextWindow: 1_000_000,
      },
    ],
  },
};

export function findModelSpec(provider: BatchProviderName, modelId: string): ModelPricingSpec {
  const spec = PROVIDER_CATALOG[provider];
  const exact = spec.models.find((m) => m.id === modelId);
  return exact ?? spec.models[0];
}

export function listAllModels(): ModelPricingSpec[] {
  return [
    ...PROVIDER_CATALOG.openai.models,
    ...PROVIDER_CATALOG.anthropic.models,
    ...PROVIDER_CATALOG.gemini.models,
  ];
}

export interface CostEstimateInput {
  totalItems: number;
  avgInputTokens: number;
  avgOutputTokens: number;
  dedupHitRatio: number; // [0, 1]
  spilloverRatio: number; // [0, 1] of unique items routed to sync fast-lane
  model: ModelPricingSpec;
}

export interface CostEstimateBreakdown {
  naiveSyncCostUsd: number;
  naiveBatchCostUsd: number;
  batchpilotCostUsd: number;
  savingsVsSyncUsd: number;
  savingsVsSyncPct: number;
  dedupSavedUsd: number;
  batchDiscountSavedUsd: number;
  spilloverCostPremiumUsd: number;
}

export function estimateBlendedCost(input: CostEstimateInput): CostEstimateBreakdown {
  const totalInM = (input.totalItems * input.avgInputTokens) / 1_000_000;
  const totalOutM = (input.totalItems * input.avgOutputTokens) / 1_000_000;

  const naiveSyncCostUsd =
    totalInM * input.model.syncInputPer1M + totalOutM * input.model.syncOutputPer1M;

  const batchFactor = 1 - input.model.batchDiscount;
  const naiveBatchCostUsd = naiveSyncCostUsd * batchFactor;

  const uniqueFactor = Math.max(0, Math.min(1, 1 - input.dedupHitRatio));
  const spill = Math.max(0, Math.min(1, input.spilloverRatio));
  const blendedMultiplier = (1 - spill) * batchFactor + spill;

  const batchpilotCostUsd = naiveSyncCostUsd * uniqueFactor * blendedMultiplier;
  const dedupSavedUsd = naiveSyncCostUsd * (1 - uniqueFactor);
  const batchDiscountSavedUsd =
    naiveSyncCostUsd * uniqueFactor * (1 - spill) * input.model.batchDiscount;
  const spilloverCostPremiumUsd =
    naiveSyncCostUsd * uniqueFactor * spill * input.model.batchDiscount;

  const savingsVsSyncUsd = naiveSyncCostUsd - batchpilotCostUsd;
  const savingsVsSyncPct = naiveSyncCostUsd > 0 ? (savingsVsSyncUsd / naiveSyncCostUsd) * 100 : 0;

  return {
    naiveSyncCostUsd,
    naiveBatchCostUsd,
    batchpilotCostUsd,
    savingsVsSyncUsd,
    savingsVsSyncPct,
    dedupSavedUsd,
    batchDiscountSavedUsd,
    spilloverCostPremiumUsd,
  };
}
