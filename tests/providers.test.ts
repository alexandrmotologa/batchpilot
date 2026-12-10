import { describe, expect, it } from "vitest";
import { type BatchRequestItem } from "@batchpilot/core";
import {
  estimateBlendedCost,
  findModelSpec,
  formatItemsToProviderJsonl,
  generateN8nBlueprint,
  parseProviderBatchResultLine,
} from "@batchpilot/providers";

describe("@batchpilot/providers", () => {
  const sampleItem: BatchRequestItem = {
    customId: "row-101",
    provider: "openai",
    model: "gpt-4o-mini",
    systemPrompt: "Extract fields",
    userInput: "Invoice #882 total $42.50",
    maxTokens: 256,
    jsonSchema: {
      type: "object",
      required: ["total"],
      properties: { total: { type: "number" } },
    },
  };

  it("formats provider-compliant JSONL lines for OpenAI, Anthropic, and Gemini", () => {
    const openaiLine = JSON.parse(formatItemsToProviderJsonl([sampleItem], "openai"));
    expect(openaiLine.custom_id).toBe("row-101");
    expect(openaiLine.url).toBe("/v1/chat/completions");
    expect(openaiLine.body.response_format.type).toBe("json_schema");

    const anthropicLine = JSON.parse(
      formatItemsToProviderJsonl([{ ...sampleItem, provider: "anthropic", model: "claude-3-5-haiku-latest" }], "anthropic")
    );
    expect(anthropicLine.custom_id).toBe("row-101");
    expect(anthropicLine.params.system).toBe("Extract fields");
    expect(anthropicLine.params.messages[0].role).toBe("user");

    const geminiLine = JSON.parse(
      formatItemsToProviderJsonl([{ ...sampleItem, provider: "gemini", model: "gemini-2.5-flash" }], "gemini")
    );
    expect(geminiLine.key).toBe("row-101");
    expect(geminiLine.request.generationConfig.responseMimeType).toBe("application/json");
  });

  it("parses provider batch result JSONL outputs uniformly", () => {
    const openaiOut = parseProviderBatchResultLine(
      JSON.stringify({
        custom_id: "r1",
        response: {
          status_code: 200,
          body: { choices: [{ message: { content: '{"ok":true}' } }] },
        },
      }),
      "openai"
    );
    expect(openaiOut).toEqual({ customId: "r1", ok: true, rawOutput: '{"ok":true}' });

    const anthropicOut = parseProviderBatchResultLine(
      JSON.stringify({
        custom_id: "r2",
        result: {
          type: "succeeded",
          message: { content: [{ type: "text", text: '{"ok":true}' }] },
        },
      }),
      "anthropic"
    );
    expect(anthropicOut).toEqual({ customId: "r2", ok: true, rawOutput: '{"ok":true}' });

    const geminiOut = parseProviderBatchResultLine(
      JSON.stringify({
        key: "r3",
        response: {
          candidates: [{ content: { parts: [{ text: '{"ok":true}' }] } }],
        },
      }),
      "gemini"
    );
    expect(geminiOut).toEqual({ customId: "r3", ok: true, rawOutput: '{"ok":true}' });
  });

  it("computes exact blended cost savings formula", () => {
    const model = findModelSpec("openai", "gpt-4o");
    const res = estimateBlendedCost({
      totalItems: 100_000,
      avgInputTokens: 500,
      avgOutputTokens: 200,
      dedupHitRatio: 0.2,
      spilloverRatio: 0.1,
      model,
    });
    // Unique = 80%, Batch 90% @ 0.5 + Sync 10% @ 1.0 => 0.8 * 0.55 = 0.44 => 56% savings
    expect(res.savingsVsSyncPct).toBeCloseTo(56, 2);
    expect(res.batchpilotCostUsd).toBeLessThan(res.naiveBatchCostUsd);
  });

  it("generates an importable n8n workflow blueprint", () => {
    const wf = generateN8nBlueprint({
      provider: "anthropic",
      model: "claude-3-5-haiku-latest",
      slaHours: 12,
    }) as { nodes: Array<{ name: string }>; connections: Record<string, unknown> };
    expect(wf.nodes.length).toBeGreaterThanOrEqual(7);
    expect(Object.keys(wf.connections).length).toBeGreaterThanOrEqual(6);
  });
});
