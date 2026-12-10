import type { BatchProviderName, BatchRequestItem, PlannedShard } from "@batchpilot/core";
import {
  formatAnthropicJsonlLine,
  formatGeminiJsonlLine,
  formatItemsToProviderJsonl,
  formatOpenAiJsonlLine,
  parseProviderBatchResultLine,
} from "./formatters.js";

export type BatchJobStatus = "in_progress" | "completed" | "failed" | "cancelled";

export interface BatchSubmissionResult {
  batchId: string;
  shardId: string;
  status: BatchJobStatus;
  submittedIds: string[];
}

export interface BatchItemOutcome {
  customId: string;
  ok: boolean;
  rawOutput?: string;
  error?: string;
}

export interface BatchPollResult {
  batchId: string;
  status: BatchJobStatus;
  completedOutcomes: BatchItemOutcome[];
  pendingIds: string[];
}

export interface SyncExecutionResult {
  customId: string;
  ok: boolean;
  statusCode: number;
  retryAfterMs?: number;
  rawOutput?: string;
  error?: string;
}

export interface BatchProviderAdapter {
  readonly provider: BatchProviderName;
  submitBatchShard(shard: PlannedShard): Promise<BatchSubmissionResult>;
  pollBatch(batchId: string): Promise<BatchPollResult>;
  cancelBatch(batchId: string): Promise<void>;
  executeSyncFastLane(item: BatchRequestItem): Promise<SyncExecutionResult>;
}

export function parseRetryAfterMs(headers: Headers): number | undefined {
  const retryAfterMs = headers.get("retry-after-ms");
  if (retryAfterMs) {
    const num = Number(retryAfterMs);
    if (Number.isFinite(num) && num >= 0) return num;
  }
  const retryAfter = headers.get("retry-after");
  if (!retryAfter) return undefined;
  const seconds = Number(retryAfter);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.ceil(seconds * 1000);
  }
  const dateMs = Date.parse(retryAfter);
  if (!Number.isNaN(dateMs)) {
    return Math.max(0, dateMs - Date.now());
  }
  return undefined;
}

export interface LiveAdapterConfig {
  apiKey: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}

export class OpenAIBatchAdapter implements BatchProviderAdapter {
  readonly provider = "openai" as const;
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly batchToIds = new Map<string, string[]>();

  constructor(config: LiveAdapterConfig) {
    this.apiKey = config.apiKey;
    this.baseUrl = (config.baseUrl ?? "https://api.openai.com/v1").replace(/\/$/, "");
    this.fetchImpl = config.fetchImpl ?? fetch;
  }

  async submitBatchShard(shard: PlannedShard): Promise<BatchSubmissionResult> {
    const jsonl = formatItemsToProviderJsonl(shard.items, "openai");
    const formData = new FormData();
    formData.append("purpose", "batch");
    formData.append("file", new Blob([jsonl], { type: "application/jsonl" }), `${shard.shardId}.jsonl`);

    const fileRes = await this.fetchImpl(`${this.baseUrl}/files`, {
      method: "POST",
      headers: { Authorization: `Bearer ${this.apiKey}` },
      body: formData,
    });
    if (!fileRes.ok) {
      throw new Error(`OpenAI /files upload failed (${fileRes.status}): ${await fileRes.text()}`);
    }
    const fileJson = (await fileRes.json()) as { id: string };

    const batchRes = await this.fetchImpl(`${this.baseUrl}/batches`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        input_file_id: fileJson.id,
        endpoint: "/v1/chat/completions",
        completion_window: "24h",
      }),
    });
    if (!batchRes.ok) {
      throw new Error(`OpenAI /batches create failed (${batchRes.status}): ${await batchRes.text()}`);
    }
    const batchJson = (await batchRes.json()) as { id: string };
    const submittedIds = shard.items.map((e) => e.item.customId);
    this.batchToIds.set(batchJson.id, submittedIds);

    return {
      batchId: batchJson.id,
      shardId: shard.shardId,
      status: "in_progress",
      submittedIds,
    };
  }

  async pollBatch(batchId: string): Promise<BatchPollResult> {
    const res = await this.fetchImpl(`${this.baseUrl}/batches/${batchId}`, {
      headers: { Authorization: `Bearer ${this.apiKey}` },
    });
    if (!res.ok) {
      throw new Error(`OpenAI batch poll failed (${res.status}): ${await res.text()}`);
    }
    const data = (await res.json()) as {
      status: string;
      output_file_id?: string;
    };
    const allIds = this.batchToIds.get(batchId) ?? [];

    if (data.status === "completed" && data.output_file_id) {
      const outRes = await this.fetchImpl(`${this.baseUrl}/files/${data.output_file_id}/content`, {
        headers: { Authorization: `Bearer ${this.apiKey}` },
      });
      if (!outRes.ok) {
        throw new Error(`OpenAI output download failed (${outRes.status})`);
      }
      const text = await outRes.text();
      const completedOutcomes: BatchItemOutcome[] = [];
      const seen = new Set<string>();
      for (const line of text.split(/\r?\n/)) {
        const parsed = parseProviderBatchResultLine(line, "openai");
        if (parsed) {
          seen.add(parsed.customId);
          completedOutcomes.push(parsed);
        }
      }
      return {
        batchId,
        status: "completed",
        completedOutcomes,
        pendingIds: allIds.filter((id) => !seen.has(id)),
      };
    }

    if (data.status === "failed" || data.status === "expired") {
      return { batchId, status: "failed", completedOutcomes: [], pendingIds: allIds };
    }
    if (data.status === "cancelled" || data.status === "cancelling") {
      return { batchId, status: "cancelled", completedOutcomes: [], pendingIds: allIds };
    }

    return { batchId, status: "in_progress", completedOutcomes: [], pendingIds: allIds };
  }

  async cancelBatch(batchId: string): Promise<void> {
    await this.fetchImpl(`${this.baseUrl}/batches/${batchId}/cancel`, {
      method: "POST",
      headers: { Authorization: `Bearer ${this.apiKey}` },
    });
  }

  async executeSyncFastLane(item: BatchRequestItem): Promise<SyncExecutionResult> {
    const payload = formatOpenAiJsonlLine(item).body;
    const res = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });

    if (res.status === 429) {
      return {
        customId: item.customId,
        ok: false,
        statusCode: 429,
        retryAfterMs: parseRetryAfterMs(res.headers) ?? 1500,
        error: "HTTP 429 rate limited",
      };
    }

    if (!res.ok) {
      return {
        customId: item.customId,
        ok: false,
        statusCode: res.status,
        error: await res.text(),
      };
    }

    const body = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const rawOutput = body.choices?.[0]?.message?.content ?? "";
    return {
      customId: item.customId,
      ok: true,
      statusCode: res.status,
      rawOutput,
    };
  }
}

export class AnthropicBatchAdapter implements BatchProviderAdapter {
  readonly provider = "anthropic" as const;
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly batchToIds = new Map<string, string[]>();

  constructor(config: LiveAdapterConfig) {
    this.apiKey = config.apiKey;
    this.baseUrl = (config.baseUrl ?? "https://api.anthropic.com/v1").replace(/\/$/, "");
    this.fetchImpl = config.fetchImpl ?? fetch;
  }

  private headers(): Record<string, string> {
    return {
      "x-api-key": this.apiKey,
      "anthropic-version": "2023-06-01",
      "content-type": "application/json",
    };
  }

  async submitBatchShard(shard: PlannedShard): Promise<BatchSubmissionResult> {
    const requests = shard.items.map((e) => formatAnthropicJsonlLine(e.item));
    const res = await this.fetchImpl(`${this.baseUrl}/messages/batches`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify({ requests }),
    });
    if (!res.ok) {
      throw new Error(`Anthropic batch submit failed (${res.status}): ${await res.text()}`);
    }
    const json = (await res.json()) as { id: string };
    const submittedIds = shard.items.map((e) => e.item.customId);
    this.batchToIds.set(json.id, submittedIds);
    return {
      batchId: json.id,
      shardId: shard.shardId,
      status: "in_progress",
      submittedIds,
    };
  }

  async pollBatch(batchId: string): Promise<BatchPollResult> {
    const res = await this.fetchImpl(`${this.baseUrl}/messages/batches/${batchId}`, {
      headers: this.headers(),
    });
    if (!res.ok) {
      throw new Error(`Anthropic batch poll failed (${res.status}): ${await res.text()}`);
    }
    const json = (await res.json()) as {
      processing_status: string;
      results_url?: string;
    };
    const allIds = this.batchToIds.get(batchId) ?? [];

    if (json.processing_status === "ended" && json.results_url) {
      const outRes = await this.fetchImpl(json.results_url, {
        headers: {
          "x-api-key": this.apiKey,
          "anthropic-version": "2023-06-01",
        },
      });
      if (!outRes.ok) {
        throw new Error(`Anthropic results fetch failed (${outRes.status})`);
      }
      const text = await outRes.text();
      const completedOutcomes: BatchItemOutcome[] = [];
      const seen = new Set<string>();
      for (const line of text.split(/\r?\n/)) {
        const parsed = parseProviderBatchResultLine(line, "anthropic");
        if (parsed) {
          seen.add(parsed.customId);
          completedOutcomes.push(parsed);
        }
      }
      return {
        batchId,
        status: "completed",
        completedOutcomes,
        pendingIds: allIds.filter((id) => !seen.has(id)),
      };
    }

    if (json.processing_status === "canceling") {
      return { batchId, status: "cancelled", completedOutcomes: [], pendingIds: allIds };
    }

    return { batchId, status: "in_progress", completedOutcomes: [], pendingIds: allIds };
  }

  async cancelBatch(batchId: string): Promise<void> {
    await this.fetchImpl(`${this.baseUrl}/messages/batches/${batchId}/cancel`, {
      method: "POST",
      headers: this.headers(),
    });
  }

  async executeSyncFastLane(item: BatchRequestItem): Promise<SyncExecutionResult> {
    const params = formatAnthropicJsonlLine(item).params;
    const res = await this.fetchImpl(`${this.baseUrl}/messages`, {
      method: "POST",
      headers: this.headers(),
      body: JSON.stringify(params),
    });

    if (res.status === 429) {
      return {
        customId: item.customId,
        ok: false,
        statusCode: 429,
        retryAfterMs: parseRetryAfterMs(res.headers) ?? 2000,
        error: "HTTP 429 rate limited",
      };
    }
    if (!res.ok) {
      return {
        customId: item.customId,
        ok: false,
        statusCode: res.status,
        error: await res.text(),
      };
    }

    const body = (await res.json()) as { content?: Array<{ type: string; text?: string }> };
    const rawOutput = body.content?.find((c) => c.type === "text")?.text ?? "";
    return {
      customId: item.customId,
      ok: true,
      statusCode: res.status,
      rawOutput,
    };
  }
}

export class GeminiBatchAdapter implements BatchProviderAdapter {
  readonly provider = "gemini" as const;
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly batchToIds = new Map<string, string[]>();

  constructor(config: LiveAdapterConfig) {
    this.apiKey = config.apiKey;
    this.baseUrl = (config.baseUrl ?? "https://generativelanguage.googleapis.com/v1beta").replace(/\/$/, "");
    this.fetchImpl = config.fetchImpl ?? fetch;
  }

  async submitBatchShard(shard: PlannedShard): Promise<BatchSubmissionResult> {
    const model = shard.items[0]?.item.model ?? "gemini-2.5-flash";
    const requests = shard.items.map((e) => {
      const formatted = formatGeminiJsonlLine(e.item);
      return {
        request: formatted.request,
        metadata: { key: formatted.key },
      };
    });

    const res = await this.fetchImpl(
      `${this.baseUrl}/models/${encodeURIComponent(model)}:batchGenerateContent?key=${encodeURIComponent(this.apiKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          batch: {
            display_name: shard.shardId,
            input_config: { requests: { requests } },
          },
        }),
      }
    );
    if (!res.ok) {
      throw new Error(`Gemini batch create failed (${res.status}): ${await res.text()}`);
    }
    const json = (await res.json()) as { name: string };
    const submittedIds = shard.items.map((e) => e.item.customId);
    this.batchToIds.set(json.name, submittedIds);

    return {
      batchId: json.name,
      shardId: shard.shardId,
      status: "in_progress",
      submittedIds,
    };
  }

  async pollBatch(batchId: string): Promise<BatchPollResult> {
    const res = await this.fetchImpl(
      `${this.baseUrl}/${batchId}?key=${encodeURIComponent(this.apiKey)}`
    );
    if (!res.ok) {
      throw new Error(`Gemini batch poll failed (${res.status}): ${await res.text()}`);
    }
    const json = (await res.json()) as {
      done?: boolean;
      error?: { message?: string };
      response?: { inlinedResponses?: Array<Record<string, unknown>> };
    };
    const allIds = this.batchToIds.get(batchId) ?? [];

    if (json.done) {
      if (json.error) {
        return { batchId, status: "failed", completedOutcomes: [], pendingIds: allIds };
      }
      const inlined = json.response?.inlinedResponses ?? [];
      const completedOutcomes: BatchItemOutcome[] = [];
      const seen = new Set<string>();
      for (const entry of inlined) {
        const key = String((entry.metadata as Record<string, unknown> | undefined)?.key ?? "");
        const parsed = parseProviderBatchResultLine(JSON.stringify({ key, ...entry }), "gemini");
        if (parsed) {
          seen.add(parsed.customId);
          completedOutcomes.push(parsed);
        }
      }
      return {
        batchId,
        status: "completed",
        completedOutcomes,
        pendingIds: allIds.filter((id) => !seen.has(id)),
      };
    }

    return { batchId, status: "in_progress", completedOutcomes: [], pendingIds: allIds };
  }

  async cancelBatch(batchId: string): Promise<void> {
    await this.fetchImpl(
      `${this.baseUrl}/${batchId}:cancel?key=${encodeURIComponent(this.apiKey)}`,
      { method: "POST" }
    );
  }

  async executeSyncFastLane(item: BatchRequestItem): Promise<SyncExecutionResult> {
    const formatted = formatGeminiJsonlLine(item);
    const res = await this.fetchImpl(
      `${this.baseUrl}/models/${encodeURIComponent(item.model)}:generateContent?key=${encodeURIComponent(this.apiKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(formatted.request),
      }
    );

    if (res.status === 429) {
      return {
        customId: item.customId,
        ok: false,
        statusCode: 429,
        retryAfterMs: parseRetryAfterMs(res.headers) ?? 1500,
        error: "HTTP 429 rate limited",
      };
    }
    if (!res.ok) {
      return {
        customId: item.customId,
        ok: false,
        statusCode: res.status,
        error: await res.text(),
      };
    }
    const json = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const rawOutput = json.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("") ?? "";
    return {
      customId: item.customId,
      ok: true,
      statusCode: res.status,
      rawOutput,
    };
  }
}

export function createLiveAdapter(
  provider: BatchProviderName,
  config: LiveAdapterConfig
): BatchProviderAdapter {
  switch (provider) {
    case "openai":
      return new OpenAIBatchAdapter(config);
    case "anthropic":
      return new AnthropicBatchAdapter(config);
    case "gemini":
      return new GeminiBatchAdapter(config);
  }
}
