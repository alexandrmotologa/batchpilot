import { NextResponse } from "next/server";
import { z } from "zod";
import { runScaledSlaSimulation } from "@batchpilot/scheduler";

const simulateSchema = z.object({
  provider: z.enum(["openai", "anthropic", "gemini"]),
  model: z.string().min(1),
  totalItems: z.number().min(100).max(2_000_000),
  duplicateRate: z.number().min(0).max(0.85),
  avgInputTokens: z.number().min(20).max(32_000),
  avgOutputTokens: z.number().min(10).max(8_000),
  slaHours: z.number().min(1).max(48),
  stallAtHour: z.number().min(0).max(48),
  stragglerRatio: z.number().min(0).max(1),
  rateLimit429Probability: z.number().min(0).max(0.6),
  safetyFactorKappa: z.number().min(0).max(1).default(0.15),
  corruptionRate: z.number().min(0).max(0.3).optional(),
  customRpm: z.number().min(10).max(100_000).optional(),
  customTpm: z.number().min(1_000).max(50_000_000).optional(),
});

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const parsed = simulateSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid simulation parameters", issues: parsed.error.issues },
        { status: 400 }
      );
    }

    const result = runScaledSlaSimulation(parsed.data);
    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Simulation error" },
      { status: 500 }
    );
  }
}
