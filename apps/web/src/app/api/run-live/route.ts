import { NextResponse } from "next/server";
import { z } from "zod";
import {
  deduplicateItems,
  parseDatasetToItems,
  planShards,
} from "@batchpilot/core";
import {
  createLiveAdapter,
  findModelSpec,
  PROVIDER_CATALOG,
} from "@batchpilot/providers";
import { repairAndValidate, type JsonSchemaNode } from "@batchpilot/repair";
import { AimdRateLimiter } from "@batchpilot/scheduler";

const runLiveSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("sync_fast_lane"),
    provider: z.enum(["openai", "anthropic", "gemini"]),
    model: z.string().min(1),
    apiKey: z.string().min(8),
    datasetText: z.string().min(1),
    systemPrompt: z.string().default("Return valid structured JSON."),
    userPromptTemplate: z.string().default(""),
    jsonSchema: z.record(z.unknown()),
  }),
  z.object({
    action: z.literal("submit_batch"),
    provider: z.enum(["openai", "anthropic", "gemini"]),
    model: z.string().min(1),
    apiKey: z.string().min(8),
    datasetText: z.string().min(1),
    systemPrompt: z.string().default("Return valid structured JSON."),
    userPromptTemplate: z.string().default(""),
    jsonSchema: z.record(z.unknown()).optional(),
  }),
  z.object({
    action: z.literal("poll_batch"),
    provider: z.enum(["openai", "anthropic", "gemini"]),
    apiKey: z.string().min(8),
    batchId: z.string().min(1),
  }),
]);

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const parsed = runLiveSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid live run payload", issues: parsed.error.issues },
        { status: 400 }
      );
    }

    const input = parsed.data;
    const adapter = createLiveAdapter(input.provider, { apiKey: input.apiKey.trim() });

    if (input.action === "poll_batch") {
      const poll = await adapter.pollBatch(input.batchId.trim());
      return NextResponse.json(poll);
    }

    const modelSpec = findModelSpec(input.provider, input.model);
    const items = parseDatasetToItems(input.datasetText, {
      provider: input.provider,
      model: modelSpec.id,
      systemPrompt: input.systemPrompt,
      userPromptTemplate: input.userPromptTemplate,
      jsonSchema: input.jsonSchema,
    }).slice(0, 15);

    if (items.length === 0) {
      return NextResponse.json({ error: "No dataset rows parsed." }, { status: 400 });
    }

    const dedup = deduplicateItems(items);

    if (input.action === "submit_batch") {
      const shardPlan = planShards(
        dedup.uniqueItems,
        PROVIDER_CATALOG[input.provider].shardLimits
      );
      const submission = await adapter.submitBatchShard(shardPlan.shards[0]);
      return NextResponse.json({
        action: "submit_batch",
        dedupStats: dedup.stats,
        submission,
      });
    }

    // sync_fast_lane execution with AIMD + AST repair
    const aimd = new AimdRateLimiter({
      initialRatePerSec: 10,
      minRatePerSec: 1,
      maxRatePerSec: 25,
      additiveIncrease: 1,
      multiplicativeBeta: 0.5,
    });

    const uniqueResults: Record<
      string,
      {
        customId: string;
        ok: boolean;
        repaired: boolean;
        data?: unknown;
        rawOutput?: string;
        error?: string;
        operations: string[];
      }
    > = {};

    for (const entry of dedup.uniqueItems) {
      const delay = aimd.getDelayBeforeDispatchMs(Date.now());
      if (delay > 0) {
        await new Promise((r) => setTimeout(r, Math.min(delay, 3000)));
      }
      aimd.reserveSlot(Date.now());
      const res = await adapter.executeSyncFastLane(entry.item);

      if (res.statusCode === 429) {
        aimd.onRateLimit(res.retryAfterMs ?? 1500, Date.now());
        uniqueResults[entry.item.customId] = {
          customId: entry.item.customId,
          ok: false,
          repaired: false,
          error: res.error ?? "HTTP 429 rate limited",
          operations: [],
        };
        continue;
      }

      if (!res.ok || res.rawOutput === undefined) {
        uniqueResults[entry.item.customId] = {
          customId: entry.item.customId,
          ok: false,
          repaired: false,
          error: res.error ?? `HTTP ${res.statusCode}`,
          operations: [],
        };
        continue;
      }

      aimd.onSuccess();
      const validated = repairAndValidate(res.rawOutput, input.jsonSchema as JsonSchemaNode);
      uniqueResults[entry.item.customId] = {
        customId: entry.item.customId,
        ok: validated.ok,
        repaired: validated.repaired,
        data: validated.data,
        rawOutput: res.rawOutput,
        error: validated.errors.map((e) => `${e.path}: ${e.message}`).join("; ") || undefined,
        operations: validated.operations.map((o) => o.type),
      };
    }

    const rows = items.map((item) => {
      const canonicalId = dedup.duplicateToCanonicalId[item.customId] ?? item.customId;
      const base = uniqueResults[canonicalId];
      return {
        ...base,
        customId: item.customId,
        canonicalId,
        dedupHit: canonicalId !== item.customId,
      };
    });

    return NextResponse.json({
      action: "sync_fast_lane",
      dedupStats: dedup.stats,
      aimd: aimd.getSnapshot(),
      rows,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Live provider execution failed" },
      { status: 500 }
    );
  }
}
