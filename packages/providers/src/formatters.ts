import type { BatchProviderName, BatchRequestItem, DeduplicatedItem } from "@batchpilot/core";

export function formatOpenAiJsonlLine(item: BatchRequestItem): Record<string, unknown> {
  const messages: Array<{ role: string; content: string }> = [];
  if (item.systemPrompt) {
    messages.push({ role: "system", content: item.systemPrompt });
  }
  messages.push({ role: "user", content: item.userInput });

  const body: Record<string, unknown> = {
    model: item.model,
    messages,
    temperature: item.temperature ?? 0,
  };

  if (item.maxTokens) {
    body.max_tokens = item.maxTokens;
  }

  if (item.jsonSchema) {
    body.response_format = {
      type: "json_schema",
      json_schema: {
        name: "batchpilot_output",
        strict: true,
        schema: item.jsonSchema,
      },
    };
  }

  return {
    custom_id: item.customId,
    method: "POST",
    url: "/v1/chat/completions",
    body,
  };
}

export function formatAnthropicJsonlLine(item: BatchRequestItem): Record<string, unknown> {
  const params: Record<string, unknown> = {
    model: item.model,
    max_tokens: item.maxTokens ?? 1024,
    temperature: item.temperature ?? 0,
    messages: [{ role: "user", content: item.userInput }],
  };

  if (item.systemPrompt) {
    params.system = item.systemPrompt;
  }

  return {
    custom_id: item.customId,
    params,
  };
}

export function formatGeminiJsonlLine(item: BatchRequestItem): Record<string, unknown> {
  const request: Record<string, unknown> = {
    contents: [
      {
        role: "user",
        parts: [{ text: item.userInput }],
      },
    ],
    generationConfig: {
      temperature: item.temperature ?? 0,
      ...(item.maxTokens ? { maxOutputTokens: item.maxTokens } : {}),
      ...(item.jsonSchema
        ? {
            responseMimeType: "application/json",
            responseSchema: item.jsonSchema,
          }
        : {}),
    },
  };

  if (item.systemPrompt) {
    request.systemInstruction = {
      parts: [{ text: item.systemPrompt }],
    };
  }

  return {
    key: item.customId,
    request,
  };
}

export function formatProviderLine(item: BatchRequestItem, provider: BatchProviderName): string {
  switch (provider) {
    case "openai":
      return JSON.stringify(formatOpenAiJsonlLine(item));
    case "anthropic":
      return JSON.stringify(formatAnthropicJsonlLine(item));
    case "gemini":
      return JSON.stringify(formatGeminiJsonlLine(item));
  }
}

export function formatItemsToProviderJsonl(
  items: Array<BatchRequestItem | DeduplicatedItem>,
  provider: BatchProviderName
): string {
  return items
    .map((entry) => {
      const item = "item" in entry ? entry.item : entry;
      return formatProviderLine(item, provider);
    })
    .join("\n");
}

export interface ParsedBatchOutputLine {
  customId: string;
  ok: boolean;
  rawOutput?: string;
  error?: string;
}

export function parseProviderBatchResultLine(
  line: string,
  provider: BatchProviderName
): ParsedBatchOutputLine | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  const parsed = JSON.parse(trimmed) as Record<string, unknown>;

  if (provider === "openai") {
    const customId = String(parsed.custom_id ?? "");
    const response = parsed.response as Record<string, unknown> | undefined;
    const statusCode = Number(response?.status_code ?? 0);
    if (statusCode >= 200 && statusCode < 300) {
      const body = response?.body as Record<string, unknown> | undefined;
      const choices = body?.choices as Array<Record<string, unknown>> | undefined;
      const content = (choices?.[0]?.message as Record<string, unknown> | undefined)?.content;
      return { customId, ok: true, rawOutput: String(content ?? "") };
    }
    const errObj = parsed.error as Record<string, unknown> | undefined;
    return {
      customId,
      ok: false,
      error: String(errObj?.message ?? `HTTP ${statusCode || 500}`),
    };
  }

  if (provider === "anthropic") {
    const customId = String(parsed.custom_id ?? "");
    const result = parsed.result as Record<string, unknown> | undefined;
    if (result?.type === "succeeded") {
      const message = result.message as Record<string, unknown> | undefined;
      const content = message?.content as Array<Record<string, unknown>> | undefined;
      const textPart = content?.find((c) => c.type === "text")?.text ?? "";
      return { customId, ok: true, rawOutput: String(textPart) };
    }
    return {
      customId,
      ok: false,
      error: String((result?.error as Record<string, unknown> | undefined)?.message ?? result?.type ?? "Batch error"),
    };
  }

  // Gemini batch output line
  const customId = String(parsed.key ?? parsed.custom_id ?? "");
  const response = parsed.response as Record<string, unknown> | undefined;
  const candidates = response?.candidates as Array<Record<string, unknown>> | undefined;
  const parts = (candidates?.[0]?.content as Record<string, unknown> | undefined)?.parts as
    | Array<Record<string, unknown>>
    | undefined;
  if (parts && parts.length > 0) {
    const text = parts.map((p) => String(p.text ?? "")).join("");
    return { customId, ok: true, rawOutput: text };
  }
  const errObj = parsed.error as Record<string, unknown> | undefined;
  return {
    customId,
    ok: false,
    error: String(errObj?.message ?? "Gemini batch item failed"),
  };
}
