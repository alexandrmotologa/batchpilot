import { NextResponse } from "next/server";
import { z } from "zod";
import {
  deduplicateItems,
  parseDatasetToItems,
  planShards,
} from "@batchpilot/core";
import {
  estimateBlendedCost,
  findModelSpec,
  formatItemsToProviderJsonl,
  generateN8nBlueprint,
  PROVIDER_CATALOG,
} from "@batchpilot/providers";

const compileSchema = z.object({
  datasetText: z.string().min(1),
  format: z.enum(["auto", "csv", "ndjson"]).default("auto"),
  provider: z.enum(["openai", "anthropic", "gemini"]),
  model: z.string().min(1),
  systemPrompt: z.string().default("Return valid structured JSON."),
  userPromptTemplate: z.string().default(""),
  slaHours: z.number().min(1).max(48).default(24),
  maxTokens: z.number().min(32).max(16384).default(512),
  jsonSchema: z.record(z.unknown()).optional(),
});

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const parsed = compileSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid compile payload", issues: parsed.error.issues },
        { status: 400 }
      );
    }

    const input = parsed.data;
    const modelSpec = findModelSpec(input.provider, input.model);
    const items = parseDatasetToItems(input.datasetText, {
      provider: input.provider,
      model: modelSpec.id,
      systemPrompt: input.systemPrompt,
      userPromptTemplate: input.userPromptTemplate,
      maxTokens: input.maxTokens,
      jsonSchema: input.jsonSchema,
      format: input.format,
    });

    if (items.length === 0) {
      return NextResponse.json(
        { error: "Dataset parsed cleanly but contained zero data rows." },
        { status: 400 }
      );
    }

    const dedup = deduplicateItems(items);
    const shardPlan = planShards(
      dedup.uniqueItems,
      PROVIDER_CATALOG[input.provider].shardLimits
    );

    const shards = shardPlan.shards.map((s) => ({
      shardId: s.shardId,
      filename: `${input.provider}-${s.shardId}.jsonl`,
      itemCount: s.itemCount,
      estimatedBytes: s.estimatedBytes,
      estimatedInputTokens: s.estimatedInputTokens,
      jsonlContent: formatItemsToProviderJsonl(s.items, input.provider),
    }));

    const avgIn =
      dedup.uniqueItems.reduce((sum, e) => sum + e.estimatedInputTokens, 0) /
      Math.max(1, dedup.uniqueItems.length);
    const avgOut =
      dedup.uniqueItems.reduce((sum, e) => sum + e.estimatedOutputTokens, 0) /
      Math.max(1, dedup.uniqueItems.length);

    const cost = estimateBlendedCost({
      totalItems: dedup.stats.totalSubmitted,
      avgInputTokens: avgIn,
      avgOutputTokens: avgOut,
      dedupHitRatio: dedup.stats.dedupHitRatio,
      spilloverRatio: 0,
      model: modelSpec,
    });

    const n8nBlueprint = generateN8nBlueprint({
      provider: input.provider,
      model: modelSpec.id,
      slaHours: input.slaHours,
    });

    return NextResponse.json({
      provider: input.provider,
      model: modelSpec.id,
      dedup: {
        stats: dedup.stats,
        duplicateToCanonicalId: dedup.duplicateToCanonicalId,
        hashToCanonicalId: dedup.hashToCanonicalId,
        uniquePreview: dedup.uniqueItems.slice(0, 50).map((u) => ({
          customId: u.item.customId,
          contentHash: u.contentHash,
          estimatedInputTokens: u.estimatedInputTokens,
          duplicateCount: u.duplicateCustomIds.length,
          duplicateIds: u.duplicateCustomIds,
        })),
      },
      shardPlan: {
        totalShards: shardPlan.totalShards,
        totalUniqueItems: shardPlan.totalUniqueItems,
        totalBytes: shardPlan.totalBytes,
        totalInputTokens: shardPlan.totalInputTokens,
      },
      shards,
      cost,
      n8nBlueprint,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Compile failed" },
      { status: 400 }
    );
  }
}
