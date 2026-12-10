import { NextResponse } from "next/server";
import { z } from "zod";
import { repairAndValidate, type JsonSchemaNode } from "@batchpilot/repair";

const repairSchema = z.object({
  rawText: z.string().min(1),
  jsonSchema: z.record(z.unknown()),
});

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const parsed = repairSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid repair request", issues: parsed.error.issues },
        { status: 400 }
      );
    }

    const result = repairAndValidate(
      parsed.data.rawText,
      parsed.data.jsonSchema as JsonSchemaNode
    );
    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Repair execution failed" },
      { status: 500 }
    );
  }
}
