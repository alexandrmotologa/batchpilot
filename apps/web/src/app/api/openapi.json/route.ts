import { NextResponse } from "next/server";

export async function GET() {
  const spec = {
    openapi: "3.1.0",
    info: {
      title: "batchpilot API",
      version: "1.0.0",
      description:
        "Asynchronous GenAI batch orchestration, dual-lane SLA spillover simulation, provider JSONL compilation, and deterministic partial-JSON AST repair.",
    },
    paths: {
      "/api/health": {
        get: {
          summary: "Health check and provider/model catalog",
          responses: { "200": { description: "Service status and supported models" } },
        },
      },
      "/api/simulate": {
        post: {
          summary: "Run dual-lane SLA spillover and AIMD 429 simulation",
          responses: { "200": { description: "Timeline, cost breakdown, and 3-way strategy comparison" } },
        },
      },
      "/api/repair": {
        post: {
          summary: "Repair a single broken LLM JSON payload and validate against JSON Schema",
          responses: { "200": { description: "Repaired JSON, byte operations, and scalar coercion audit" } },
        },
      },
      "/api/repair-batch": {
        post: {
          summary: "Repair a multi-line provider JSONL output stream and split DLQ rows",
          responses: { "200": { description: "Summary counts, repaired.jsonl, and dlq.jsonl" } },
        },
      },
      "/api/compile": {
        post: {
          summary: "Deduplicate CSV/NDJSON rows via SHA-256 and compile provider .jsonl shards + n8n workflow",
          responses: { "200": { description: "Shards, dedup manifest, cost estimate, and n8n JSON" } },
        },
      },
      "/api/run-live": {
        post: {
          summary: "Execute a micro-batch (up to 15 items) against live OpenAI, Anthropic, or Gemini APIs using BYOK",
          responses: { "200": { description: "Live outputs with dedup hits and AST repair status" } },
        },
      },
    },
  };

  return NextResponse.json(spec);
}
