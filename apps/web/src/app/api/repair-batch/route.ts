import { NextResponse } from "next/server";
import { z } from "zod";
import { parseProviderBatchResultLine } from "@batchpilot/providers";
import { repairAndValidate, type JsonSchemaNode } from "@batchpilot/repair";

const repairBatchSchema = z.object({
  content: z.string().min(1),
  providerFormat: z.enum(["auto", "raw", "openai", "anthropic", "gemini"]).default("auto"),
  jsonSchema: z.record(z.unknown()),
});

function extractLinePayload(
  line: string,
  format: "auto" | "raw" | "openai" | "anthropic" | "gemini",
  index: number
): { customId: string; rawPayload: string } {
  const fallbackId = `row-${String(index + 1).padStart(4, "0")}`;
  if (format === "raw") {
    return { customId: fallbackId, rawPayload: line };
  }

  try {
    const obj = JSON.parse(line) as Record<string, unknown>;
    if (typeof obj.raw === "string") {
      return { customId: String(obj.custom_id ?? obj.id ?? fallbackId), rawPayload: obj.raw };
    }
    if (format === "openai" || (format === "auto" && "response" in obj && "custom_id" in obj)) {
      const parsed = parseProviderBatchResultLine(line, "openai");
      if (parsed?.ok && parsed.rawOutput !== undefined) {
        return { customId: parsed.customId || fallbackId, rawPayload: parsed.rawOutput };
      }
    }
    if (format === "anthropic" || (format === "auto" && "result" in obj && "custom_id" in obj)) {
      const parsed = parseProviderBatchResultLine(line, "anthropic");
      if (parsed?.ok && parsed.rawOutput !== undefined) {
        return { customId: parsed.customId || fallbackId, rawPayload: parsed.rawOutput };
      }
    }
    if (format === "gemini" || (format === "auto" && "key" in obj && "response" in obj)) {
      const parsed = parseProviderBatchResultLine(line, "gemini");
      if (parsed?.ok && parsed.rawOutput !== undefined) {
        return { customId: parsed.customId || fallbackId, rawPayload: parsed.rawOutput };
      }
    }
  } catch {
    // Line is truncated/broken JSON itself; pass directly to AST repairer.
  }

  return { customId: fallbackId, rawPayload: line };
}

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const parsed = repairBatchSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid repair-batch request", issues: parsed.error.issues },
        { status: 400 }
      );
    }

    const lines = parsed.data.content
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    const schema = parsed.data.jsonSchema as JsonSchemaNode;
    const rows: Array<{
      customId: string;
      status: "VALID" | "REPAIRED" | "DLQ";
      operations: string[];
      coercedCount: number;
      durationMs: number;
      data?: unknown;
      errors: Array<{ path: string; message: string }>;
      rawPayload: string;
    }> = [];

    const repairedJsonlLines: string[] = [];
    const dlqJsonlLines: string[] = [];

    let validClean = 0;
    let repairedCount = 0;
    let dlqCount = 0;
    let totalDurationMs = 0;

    for (let i = 0; i < lines.length; i++) {
      const { customId, rawPayload } = extractLinePayload(lines[i], parsed.data.providerFormat, i);
      const res = repairAndValidate(rawPayload, schema);
      totalDurationMs += res.durationMs;

      if (res.ok) {
        const status = res.repaired ? "REPAIRED" : "VALID";
        if (res.repaired) repairedCount += 1;
        else validClean += 1;

        repairedJsonlLines.push(
          JSON.stringify({
            custom_id: customId,
            repaired: res.repaired,
            coerced_fields: res.coercedFields,
            data: res.data,
          })
        );
        rows.push({
          customId,
          status,
          operations: res.operations.map((o) => o.type),
          coercedCount: res.coercedFields.length,
          durationMs: res.durationMs,
          data: res.data,
          errors: [],
          rawPayload,
        });
      } else {
        dlqCount += 1;
        dlqJsonlLines.push(
          JSON.stringify({
            custom_id: customId,
            errors: res.errors,
            raw: rawPayload,
          })
        );
        rows.push({
          customId,
          status: "DLQ",
          operations: res.operations.map((o) => o.type),
          coercedCount: 0,
          durationMs: res.durationMs,
          errors: res.errors,
          rawPayload,
        });
      }
    }

    return NextResponse.json({
      summary: {
        totalRows: lines.length,
        validClean,
        repairedCount,
        dlqCount,
        totalDurationMs: Number(totalDurationMs.toFixed(2)),
      },
      rows,
      repairedJsonl: repairedJsonlLines.join("\n"),
      dlqJsonl: dlqJsonlLines.join("\n"),
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Batch repair error" },
      { status: 500 }
    );
  }
}
