import type { BatchProviderName } from "@batchpilot/core";
import { PROVIDER_CATALOG } from "./catalog.js";

export interface N8nBlueprintOptions {
  provider: BatchProviderName;
  model: string;
  slaHours: number;
  pollIntervalSeconds?: number;
  workflowName?: string;
  repairEndpointUrl?: string;
}

export function generateN8nBlueprint(options: N8nBlueprintOptions): Record<string, unknown> {
  const spec = PROVIDER_CATALOG[options.provider];
  const pollSeconds = options.pollIntervalSeconds ?? 60;
  const workflowName =
    options.workflowName ?? `batchpilot-${options.provider}-sla-${options.slaHours}h`;

  const submitUrl =
    options.provider === "gemini"
      ? `https://generativelanguage.googleapis.com/v1beta/models/${options.model}:batchGenerateContent`
      : spec.batchEndpoint;

  const pollUrl =
    options.provider === "openai"
      ? "https://api.openai.com/v1/batches/{{ $json.batchId }}"
      : options.provider === "anthropic"
      ? "https://api.anthropic.com/v1/messages/batches/{{ $json.batchId }}"
      : "https://generativelanguage.googleapis.com/v1beta/{{ $json.batchId }}";

  const fastLaneUrl =
    options.provider === "gemini"
      ? `https://generativelanguage.googleapis.com/v1beta/models/${options.model}:generateContent`
      : spec.syncEndpoint;

  return {
    name: workflowName,
    nodes: [
      {
        id: "node-trigger",
        name: "Batch Job Trigger",
        type: "n8n-nodes-base.manualTrigger",
        typeVersion: 1,
        position: [120, 300],
        parameters: {},
      },
      {
        id: "node-dedup-shard",
        name: "SHA-256 Dedup & JSONL Shard Planner",
        type: "n8n-nodes-base.code",
        typeVersion: 2,
        position: [360, 300],
        parameters: {
          jsCode: [
            "const crypto = require('crypto');",
            `const provider = '${options.provider}';`,
            `const model = '${options.model}';`,
            `const slaDeadlineMs = Date.now() + ${options.slaHours} * 3600 * 1000;`,
            "const seen = new Map();",
            "const unique = [];",
            "const dupMap = {};",
            "for (const entry of $input.all()) {",
            "  const row = entry.json;",
            "  const canonical = JSON.stringify({ provider, model, input: row });",
            "  const hash = crypto.createHash('sha256').update(canonical).digest('hex');",
            "  if (seen.has(hash)) { dupMap[row.custom_id] = seen.get(hash); continue; }",
            "  seen.set(hash, row.custom_id);",
            "  unique.push({ ...row, contentHash: hash });",
            "}",
            "return [{ json: { provider, model, slaDeadlineMs, unique, dupMap } }];",
          ].join("\n"),
        },
      },
      {
        id: "node-submit-batch",
        name: `Submit ${spec.displayName}`,
        type: "n8n-nodes-base.httpRequest",
        typeVersion: 4.2,
        position: [620, 300],
        parameters: {
          method: "POST",
          url: submitUrl,
          sendBody: true,
          specifyBody: "json",
          jsonBody: "={{ $json }}",
        },
      },
      {
        id: "node-wait",
        name: `Wait ${pollSeconds}s`,
        type: "n8n-nodes-base.wait",
        typeVersion: 1.1,
        position: [860, 300],
        parameters: {
          amount: pollSeconds,
          unit: "seconds",
        },
      },
      {
        id: "node-poll-batch",
        name: "Poll Batch Checkpoint",
        type: "n8n-nodes-base.httpRequest",
        typeVersion: 4.2,
        position: [1100, 300],
        parameters: {
          method: "GET",
          url: pollUrl,
        },
      },
      {
        id: "node-sla-gate",
        name: "SLA Spillover Horizon Check",
        type: "n8n-nodes-base.if",
        typeVersion: 2,
        position: [1340, 300],
        parameters: {
          conditions: {
            boolean: [
              {
                value1: "={{ (Date.now() + ($json.pendingCount / 25) * 1150) >= $json.slaDeadlineMs }}",
                value2: true,
              },
            ],
          },
        },
      },
      {
        id: "node-fast-lane",
        name: "Fast-Lane Sync AIMD Drain",
        type: "n8n-nodes-base.httpRequest",
        typeVersion: 4.2,
        position: [1600, 180],
        parameters: {
          method: "POST",
          url: fastLaneUrl,
          options: {
            retry: {
              retryOnFail: true,
              maxTries: 5,
              waitBetweenTries: 1500,
            },
          },
        },
      },
      {
        id: "node-ast-repair",
        name: "Partial-JSON AST Repair & Zod Gate",
        type: "n8n-nodes-base.httpRequest",
        typeVersion: 4.2,
        position: [1860, 300],
        parameters: {
          method: "POST",
          url: options.repairEndpointUrl ?? "https://batchpilot-alpha.vercel.app/api/repair-batch",
          sendBody: true,
          specifyBody: "json",
          jsonBody: "={{ { content: $json.rawOutputs, providerFormat: '" + options.provider + "', jsonSchema: $json.schema } }}",
        },
      },
    ],
    connections: {
      "Batch Job Trigger": { main: [[{ node: "SHA-256 Dedup & JSONL Shard Planner", type: "main", index: 0 }]] },
      "SHA-256 Dedup & JSONL Shard Planner": { main: [[{ node: `Submit ${spec.displayName}`, type: "main", index: 0 }]] },
      [`Submit ${spec.displayName}`]: { main: [[{ node: `Wait ${pollSeconds}s`, type: "main", index: 0 }]] },
      [`Wait ${pollSeconds}s`]: { main: [[{ node: "Poll Batch Checkpoint", type: "main", index: 0 }]] },
      "Poll Batch Checkpoint": { main: [[{ node: "SLA Spillover Horizon Check", type: "main", index: 0 }]] },
      "SLA Spillover Horizon Check": {
        main: [
          [{ node: "Fast-Lane Sync AIMD Drain", type: "main", index: 0 }],
          [{ node: "Partial-JSON AST Repair & Zod Gate", type: "main", index: 0 }],
        ],
      },
      "Fast-Lane Sync AIMD Drain": { main: [[{ node: "Partial-JSON AST Repair & Zod Gate", type: "main", index: 0 }]] },
    },
    settings: {
      executionOrder: "v1",
    },
    meta: {
      generatedBy: "batchpilot",
      provider: options.provider,
      model: options.model,
      slaHours: options.slaHours,
    },
  };
}
