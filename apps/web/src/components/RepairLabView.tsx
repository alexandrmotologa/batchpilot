"use client";

import React, { useMemo, useState } from "react";
import { parseProviderBatchResultLine } from "@batchpilot/providers";
import {
  repairAndValidate,
  type JsonSchemaNode,
  type RepairAndValidateResult,
} from "@batchpilot/repair";
import {
  IconAlertCircle,
  IconCheck,
  IconCode,
  IconDownload,
  IconFileUpload,
  IconServer,
} from "@tabler/icons-react";
import { REPAIR_PRESETS, SCHEMA_PRESETS } from "@/lib/presets";

interface DiffSegment {
  kind: "same" | "del" | "ins";
  text: string;
}

/**
 * Compact Myers/LCS token diff for visualizing exact character/token repairs
 * between raw broken LLM output and repaired JSON.
 */
function computeTokenDiff(raw: string, repaired: string): DiffSegment[] {
  if (raw === repaired) return [{ kind: "same", text: raw }];
  // Tokenize on JSON punctuation & whitespace boundaries for crisp readable diffs
  const tokenize = (s: string) => s.match(/(\s+|[{}[\]:,"']|[^\s{}[\]:,"']+)/g) ?? [];
  const a = tokenize(raw).slice(0, 240);
  const b = tokenize(repaired).slice(0, 240);
  const m = a.length;
  const n = b.length;

  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] =
        a[i] === b[j] ? 1 + dp[i + 1][j + 1] : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const out: DiffSegment[] = [];
  const push = (kind: DiffSegment["kind"], text: string) => {
    const last = out[out.length - 1];
    if (last && last.kind === kind) last.text += text;
    else out.push({ kind, text });
  };

  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      push("same", a[i]);
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      push("del", a[i]);
      i += 1;
    } else {
      push("ins", b[j]);
      j += 1;
    }
  }
  while (i < m) push("del", a[i++]);
  while (j < n) push("ins", b[j++]);
  return out;
}

const DEFAULT_BATCH_JSONL = [
  '{"custom_id":"TKT-1001","raw":"```json\\n{\\"ticket_id\\":\\"TKT-1001\\",\\"priority\\":\\"p1\\",\\"category\\":\\"data_pipeline\\",\\"needs_escalation\\":\\"true\\",\\"confidence\\":\\"0.94\\"}\\n```"}',
  '{"custom_id":"TKT-1002","raw":"Here is the classification:\\n{\\"ticket_id\\":\\"TKT-1002\\",\\"priority\\":\\"p0\\",\\"category\\":\\"auth\\",\\"needs_escalation\\":true,\\"confidence\\":0.98,\\"summary\\":\\"SAML 403\\","}',
  '{"custom_id":"TKT-1003","raw":"{\\"ticket_id\\":\\"TKT-1003\\",\\"priority\\":\\"p2\\",\\"category\\":\\"performance\\",\\"needs_escalation\\":false,\\"confidence\\":0.87,\\"summary\\":\\"Slow table\\""}',
  '{"custom_id":"TKT-1004","raw":"{\\"ticket_id\\":\\"TKT-1004\\",\\"priority\\":\\"p1\\",\\"category\\":\\"api\\",\\"needs_escalation\\":True,\\"confidence\\":0.91,\\"status\\":"}',
  '{"custom_id":"TKT-1005","raw":"Sorry, I cannot classify without seeing HTTP headers."}',
].join("\n");

function downloadText(filename: string, content: string) {
  const blob = new Blob([content], { type: "application/x-ndjson" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function RepairLabView() {
  const [mode, setMode] = useState<"single" | "batch">("single");
  const [selectedPresetId, setSelectedPresetId] = useState<string>(REPAIR_PRESETS[0].id);
  const [rawText, setRawText] = useState<string>(REPAIR_PRESETS[0].rawText);
  const [batchText, setBatchText] = useState<string>(DEFAULT_BATCH_JSONL);
  const [providerFormat, setProviderFormat] = useState<"auto" | "raw" | "openai" | "anthropic" | "gemini">("auto");
  const [schemaId, setSchemaId] = useState<string>(REPAIR_PRESETS[0].schemaId);
  const [schemaText, setSchemaText] = useState<string>(
    JSON.stringify(SCHEMA_PRESETS[REPAIR_PRESETS[0].schemaId].schema, null, 2)
  );
  const [serverResult, setServerResult] = useState<RepairAndValidateResult | null>(null);
  const [serverLoading, setServerLoading] = useState(false);
  const [outputView, setOutputView] = useState<"formatted" | "diff">("formatted");

  const schemaParsed = useMemo<{ ok: true; schema: JsonSchemaNode } | { ok: false; error: string }>(
    () => {
      try {
        const obj = JSON.parse(schemaText) as JsonSchemaNode;
        return { ok: true, schema: obj };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : "Invalid schema JSON" };
      }
    },
    [schemaText]
  );

  const localResult = useMemo<RepairAndValidateResult | null>(() => {
    if (!schemaParsed.ok) return null;
    return repairAndValidate(rawText, schemaParsed.schema);
  }, [rawText, schemaParsed]);

  const result = serverResult ?? localResult;

  const diffSegments = useMemo(() => {
    if (!result) return [];
    return computeTokenDiff(rawText, result.repairedText);
  }, [rawText, result]);

  const batchResult = useMemo(() => {
    if (mode !== "batch" || !schemaParsed.ok) return null;
    const lines = batchText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    const rows: Array<{
      customId: string;
      status: "VALID" | "REPAIRED" | "DLQ";
      operations: string[];
      coercedCount: number;
      durationMs: number;
      errorSummary?: string;
    }> = [];
    const repairedLines: string[] = [];
    const dlqLines: string[] = [];
    let validClean = 0;
    let repairedCount = 0;
    let dlqCount = 0;

    lines.forEach((line, idx) => {
      let customId = `row-${String(idx + 1).padStart(4, "0")}`;
      let rawPayload = line;

      if (providerFormat !== "raw") {
        try {
          const obj = JSON.parse(line) as Record<string, unknown>;
          if (typeof obj.raw === "string") {
            customId = String(obj.custom_id ?? customId);
            rawPayload = obj.raw;
          } else if (providerFormat === "openai" || (providerFormat === "auto" && "response" in obj && "custom_id" in obj)) {
            const p = parseProviderBatchResultLine(line, "openai");
            if (p?.ok && p.rawOutput !== undefined) {
              customId = p.customId || customId;
              rawPayload = p.rawOutput;
            }
          } else if (providerFormat === "anthropic" || (providerFormat === "auto" && "result" in obj && "custom_id" in obj)) {
            const p = parseProviderBatchResultLine(line, "anthropic");
            if (p?.ok && p.rawOutput !== undefined) {
              customId = p.customId || customId;
              rawPayload = p.rawOutput;
            }
          } else if (providerFormat === "gemini" || (providerFormat === "auto" && "key" in obj && "response" in obj)) {
            const p = parseProviderBatchResultLine(line, "gemini");
            if (p?.ok && p.rawOutput !== undefined) {
              customId = p.customId || customId;
              rawPayload = p.rawOutput;
            }
          }
        } catch {
          // Broken raw line
        }
      }

      const r = repairAndValidate(rawPayload, schemaParsed.schema);
      if (r.ok) {
        if (r.repaired) repairedCount += 1;
        else validClean += 1;
        repairedLines.push(
          JSON.stringify({
            custom_id: customId,
            repaired: r.repaired,
            coerced_fields: r.coercedFields,
            data: r.data,
          })
        );
        rows.push({
          customId,
          status: r.repaired ? "REPAIRED" : "VALID",
          operations: r.operations.map((o) => o.type),
          coercedCount: r.coercedFields.length,
          durationMs: r.durationMs,
        });
      } else {
        dlqCount += 1;
        dlqLines.push(JSON.stringify({ custom_id: customId, errors: r.errors, raw: rawPayload }));
        rows.push({
          customId,
          status: "DLQ",
          operations: r.operations.map((o) => o.type),
          coercedCount: 0,
          durationMs: r.durationMs,
          errorSummary: r.errors.map((e) => `${e.path}: ${e.message}`).join("; "),
        });
      }
    });

    return {
      totalRows: lines.length,
      validClean,
      repairedCount,
      dlqCount,
      rows,
      repairedJsonl: repairedLines.join("\n"),
      dlqJsonl: dlqLines.join("\n"),
    };
  }, [mode, batchText, providerFormat, schemaParsed]);

  const applyPreset = (presetId: string) => {
    const preset = REPAIR_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    setSelectedPresetId(preset.id);
    setRawText(preset.rawText);
    setSchemaId(preset.schemaId);
    setSchemaText(JSON.stringify(SCHEMA_PRESETS[preset.schemaId].schema, null, 2));
    setServerResult(null);
  };

  const applySchemaPreset = (nextId: string) => {
    const preset = SCHEMA_PRESETS[nextId];
    if (!preset) return;
    setSchemaId(nextId);
    setSchemaText(JSON.stringify(preset.schema, null, 2));
    setServerResult(null);
  };

  const runServerAudit = async () => {
    if (!schemaParsed.ok) return;
    setServerLoading(true);
    try {
      const res = await fetch("/api/repair", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          rawText,
          jsonSchema: schemaParsed.schema,
        }),
      });
      if (res.ok) {
        const json = (await res.json()) as RepairAndValidateResult;
        setServerResult(json);
      }
    } finally {
      setServerLoading(false);
    }
  };

  const handleBatchUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setBatchText(await file.text());
  };

  return (
    <div className="space-y-6">
      {/* Header & Mode Bar */}
      <section className="rounded-lg border border-[#25324A] bg-[#111827] p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-base font-semibold text-[#F8FAFC]">
              Partial-JSON AST Repair & Zod Gatekeeper
            </h2>
            <div className="flex gap-1.5" role="tablist" aria-label="Repair workbench mode">
              <button
                type="button"
                role="tab"
                aria-selected={mode === "single"}
                onClick={() => setMode("single")}
                className={`nowrap-control cursor-pointer rounded-md border px-3 py-1 text-xs font-medium ${
                  mode === "single"
                    ? "border-[#22C55E] bg-[#22C55E]/15 text-[#4ADE80]"
                    : "border-[#25324A] bg-[#0B1220] text-[#CBD5E1]"
                }`}
              >
                Single Payload + Diff
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === "batch"}
                onClick={() => setMode("batch")}
                className={`nowrap-control cursor-pointer rounded-md border px-3 py-1 text-xs font-medium ${
                  mode === "batch"
                    ? "border-[#22C55E] bg-[#22C55E]/15 text-[#4ADE80]"
                    : "border-[#25324A] bg-[#0B1220] text-[#CBD5E1]"
                }`}
              >
                Batch JSONL Pipeline
              </button>
            </div>
          </div>

          {mode === "single" && (
            <button
              type="button"
              onClick={runServerAudit}
              disabled={!schemaParsed.ok || serverLoading}
              className="nowrap-control inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-[#374A6D] bg-[#161F31] px-3 py-1.5 text-xs font-medium text-[#F8FAFC] transition hover:border-[#22C55E] disabled:opacity-50"
            >
              <IconServer size={14} stroke={1.75} aria-hidden="true" />
              <span>{serverLoading ? "Auditing..." : "Verify via /api/repair"}</span>
            </button>
          )}
        </div>

        {mode === "single" && (
          <div className="flex flex-wrap gap-2">
            {REPAIR_PRESETS.map((preset) => {
              const active = selectedPresetId === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => applyPreset(preset.id)}
                  className={`nowrap-control cursor-pointer rounded-md border px-3 py-1.5 text-xs font-medium transition ${
                    active
                      ? "border-[#22C55E] bg-[#22C55E]/15 text-[#4ADE80]"
                      : "border-[#25324A] bg-[#0B1220] text-[#CBD5E1] hover:border-[#374A6D]"
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>
        )}
      </section>

      {mode === "single" ? (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="space-y-5 lg:col-span-6">
            <section className="rounded-lg border border-[#25324A] bg-[#111827] p-4">
              <div className="mb-2 flex items-center justify-between">
                <label htmlFor="repair-raw-input" className="text-xs font-semibold text-[#F8FAFC]">
                  Raw LLM Output
                </label>
                <span className="font-mono text-xs tabular-nums text-[#94A3B8]">
                  {rawText.length} chars
                </span>
              </div>
              <textarea
                id="repair-raw-input"
                rows={9}
                value={rawText}
                onChange={(e) => {
                  setServerResult(null);
                  setRawText(e.target.value);
                }}
                spellCheck={false}
                className="w-full rounded-md border border-[#2C3B59] bg-[#0B1220] p-3 font-mono text-xs leading-relaxed text-[#F8FAFC] focus:border-[#22C55E] focus:outline-none"
              />
            </section>

            <section className="rounded-lg border border-[#25324A] bg-[#111827] p-4">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <label htmlFor="repair-schema-input" className="text-xs font-semibold text-[#F8FAFC]">
                  Target JSON Schema (Compiled to Zod)
                </label>
                <div className="flex gap-1.5">
                  {Object.values(SCHEMA_PRESETS).map((sp) => (
                    <button
                      key={sp.id}
                      type="button"
                      onClick={() => applySchemaPreset(sp.id)}
                      className={`nowrap-control cursor-pointer rounded border px-2 py-1 text-[11px] font-medium ${
                        schemaId === sp.id
                          ? "border-[#22C55E] bg-[#22C55E]/15 text-[#4ADE80]"
                          : "border-[#25324A] bg-[#0B1220] text-[#94A3B8]"
                      }`}
                    >
                      {sp.label}
                    </button>
                  ))}
                </div>
              </div>
              <textarea
                id="repair-schema-input"
                rows={9}
                value={schemaText}
                onChange={(e) => {
                  setServerResult(null);
                  setSchemaText(e.target.value);
                }}
                spellCheck={false}
                className="w-full rounded-md border border-[#2C3B59] bg-[#0B1220] p-3 font-mono text-xs leading-relaxed text-[#CBD5E1] focus:border-[#22C55E] focus:outline-none"
              />
              {!schemaParsed.ok && (
                <p role="alert" className="mt-2 font-mono text-xs text-[#FCA5A5]">
                  Schema error: {schemaParsed.error}
                </p>
              )}
            </section>
          </div>

          <div className="space-y-5 lg:col-span-6">
            <section className="rounded-lg border border-[#25324A] bg-[#111827] p-4">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <IconCode size={16} stroke={1.75} className="text-[#94A3B8]" aria-hidden="true" />
                  <h3 className="text-sm font-semibold text-[#F8FAFC]">Repaired & Validated Output</h3>
                </div>

                {result && (
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="flex gap-1">
                      <button
                        type="button"
                        onClick={() => setOutputView("formatted")}
                        className={`nowrap-control cursor-pointer rounded border px-2 py-0.5 text-[11px] font-medium ${
                          outputView === "formatted"
                            ? "border-[#22C55E] bg-[#22C55E]/15 text-[#4ADE80]"
                            : "border-[#25324A] bg-[#0B1220] text-[#94A3B8]"
                        }`}
                      >
                        JSON
                      </button>
                      <button
                        type="button"
                        onClick={() => setOutputView("diff")}
                        className={`nowrap-control cursor-pointer rounded border px-2 py-0.5 text-[11px] font-medium ${
                          outputView === "diff"
                            ? "border-[#22C55E] bg-[#22C55E]/15 text-[#4ADE80]"
                            : "border-[#25324A] bg-[#0B1220] text-[#94A3B8]"
                        }`}
                      >
                        Byte Diff
                      </button>
                    </div>
                    <span className="nowrap-control rounded border border-[#25324A] bg-[#0B1220] px-2 py-0.5 font-mono text-xs tabular-nums text-[#94A3B8]">
                      {result.durationMs.toFixed(2)} ms
                    </span>
                    <span
                      className={`nowrap-control inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 font-mono text-xs font-medium ${
                        result.ok
                          ? "border-[#22C55E]/40 bg-[#22C55E]/15 text-[#4ADE80]"
                          : "border-[#EF4444]/40 bg-[#EF4444]/15 text-[#FCA5A5]"
                      }`}
                    >
                      {result.ok ? (
                        <IconCheck size={13} stroke={2} aria-hidden="true" />
                      ) : (
                        <IconAlertCircle size={13} stroke={2} aria-hidden="true" />
                      )}
                      <span>
                        {result.ok
                          ? result.repaired
                            ? "REPAIRED & VALID"
                            : "VALID FAST-PATH"
                          : "DLQ REJECTED"}
                      </span>
                    </span>
                  </div>
                )}
              </div>

              {result ? (
                outputView === "formatted" ? (
                  <pre className="max-h-72 overflow-auto rounded-md border border-[#25324A] bg-[#0B1220] p-3 font-mono text-xs leading-relaxed text-[#4ADE80]">
                    {result.repairedText || "(no JSON root token found)"}
                  </pre>
                ) : (
                  <pre className="max-h-72 overflow-auto whitespace-pre-wrap rounded-md border border-[#25324A] bg-[#0B1220] p-3 font-mono text-xs leading-relaxed">
                    {diffSegments.map((seg, i) => {
                      if (seg.kind === "del") {
                        return (
                          <span key={i} className="bg-[#EF4444]/25 text-[#FCA5A5] line-through">
                            {seg.text}
                          </span>
                        );
                      }
                      if (seg.kind === "ins") {
                        return (
                          <span key={i} className="bg-[#22C55E]/25 font-semibold text-[#4ADE80]">
                            {seg.text}
                          </span>
                        );
                      }
                      return (
                        <span key={i} className="text-[#CBD5E1]">
                          {seg.text}
                        </span>
                      );
                    })}
                  </pre>
                )
              ) : (
                <div className="rounded-md border border-[#25324A] bg-[#0B1220] p-4 text-xs text-[#94A3B8]">
                  Fix the JSON Schema syntax to run AST repair and validation.
                </div>
              )}

              {result && !result.ok && result.errors.length > 0 && (
                <div
                  role="alert"
                  className="mt-3 space-y-1 rounded-md border border-[#EF4444]/40 bg-[#EF4444]/10 p-3"
                >
                  <div className="text-xs font-semibold text-[#FCA5A5]">
                    Routed to Dead-Letter Queue (dlq.jsonl)
                  </div>
                  {result.errors.map((err, i) => (
                    <div key={i} className="font-mono text-xs text-[#FECACA]">
                      {err.path}: {err.message}
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section className="rounded-lg border border-[#25324A] bg-[#111827] p-4">
              <h3 className="mb-3 text-sm font-semibold text-[#F8FAFC]">
                AST Repair & Scalar Coercion Audit
              </h3>

              {result && result.coercedFields.length > 0 && (
                <div className="mb-4 overflow-x-auto rounded-md border border-[#25324A]">
                  <table className="w-full text-left font-mono text-xs">
                    <thead className="bg-[#0B1220] text-[#94A3B8]">
                      <tr>
                        <th className="px-3 py-2 font-medium">Field</th>
                        <th className="px-3 py-2 font-medium">Raw</th>
                        <th className="px-3 py-2 font-medium">Coerced</th>
                        <th className="px-3 py-2 font-medium">Type</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#1E293B]">
                      {result.coercedFields.map((c, idx) => (
                        <tr key={idx} className="bg-[#111827]">
                          <td className="px-3 py-2 text-[#F8FAFC]">{c.path}</td>
                          <td className="px-3 py-2 text-[#FCD34D]">{JSON.stringify(c.fromValue)}</td>
                          <td className="px-3 py-2 text-[#4ADE80]">{JSON.stringify(c.toValue)}</td>
                          <td className="px-3 py-2 text-[#38BDF8]">{c.targetType}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              <div className="max-h-56 space-y-1.5 overflow-y-auto pr-1 font-mono text-xs">
                {result && result.operations.length > 0 ? (
                  result.operations.map((op, i) => (
                    <div
                      key={i}
                      className="flex items-start justify-between gap-3 rounded-md border border-[#1E293B] bg-[#0B1220] px-3 py-2"
                    >
                      <span className="text-[#CBD5E1]">{op.detail}</span>
                      <span className="nowrap-control rounded bg-[#161F31] px-2 py-0.5 text-[11px] text-[#38BDF8]">
                        {op.type}
                      </span>
                    </div>
                  ))
                ) : (
                  <div className="rounded-md border border-[#1E293B] bg-[#0B1220] px-3 py-2 text-[#94A3B8]">
                    No AST repair edits required.
                  </div>
                )}
              </div>
            </section>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <section className="space-y-4 rounded-lg border border-[#25324A] bg-[#111827] p-4 lg:col-span-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor="batch-jsonl-input" className="text-xs font-semibold text-[#F8FAFC]">
                Batch JSONL Output Stream
              </label>
              <label className="nowrap-control inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-[#374A6D] bg-[#161F31] px-2.5 py-1 text-xs font-medium text-[#F8FAFC] hover:border-[#22C55E]">
                <IconFileUpload size={14} stroke={1.75} aria-hidden="true" />
                <span>Upload .jsonl</span>
                <input
                  type="file"
                  accept=".jsonl,.ndjson,.txt"
                  onChange={handleBatchUpload}
                  className="sr-only"
                />
              </label>
            </div>

            <div>
              <label htmlFor="batch-envelope" className="mb-1 block text-xs font-medium text-[#CBD5E1]">
                Provider Envelope Format
              </label>
              <select
                id="batch-envelope"
                value={providerFormat}
                onChange={(e) =>
                  setProviderFormat(
                    e.target.value as "auto" | "raw" | "openai" | "anthropic" | "gemini"
                  )
                }
                className="h-9 w-full rounded-md border border-[#2C3B59] bg-[#0B1220] px-2.5 text-xs text-[#F8FAFC] focus:border-[#22C55E] focus:outline-none"
              >
                <option value="auto">Auto-detect (OpenAI / Anthropic / Gemini / raw)</option>
                <option value="openai">OpenAI Batch Output</option>
                <option value="anthropic">Anthropic Message Batches</option>
                <option value="gemini">Gemini Batch Output</option>
                <option value="raw">Raw JSON lines</option>
              </select>
            </div>

            <textarea
              id="batch-jsonl-input"
              rows={10}
              value={batchText}
              onChange={(e) => setBatchText(e.target.value)}
              spellCheck={false}
              className="w-full rounded-md border border-[#2C3B59] bg-[#0B1220] p-3 font-mono text-xs leading-relaxed text-[#CBD5E1] focus:border-[#22C55E] focus:outline-none"
            />
          </section>

          <section className="space-y-4 rounded-lg border border-[#25324A] bg-[#111827] p-4 lg:col-span-7">
            {batchResult && (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap gap-2 font-mono text-xs tabular-nums">
                    <span className="nowrap-control rounded border border-[#25324A] bg-[#0B1220] px-2.5 py-1 text-[#F8FAFC]">
                      Total: {batchResult.totalRows}
                    </span>
                    <span className="nowrap-control rounded border border-[#22C55E]/40 bg-[#22C55E]/15 px-2.5 py-1 text-[#4ADE80]">
                      Repaired: {batchResult.repairedCount}
                    </span>
                    <span className="nowrap-control rounded border border-[#38BDF8]/40 bg-[#38BDF8]/15 px-2.5 py-1 text-[#38BDF8]">
                      Clean: {batchResult.validClean}
                    </span>
                    <span className="nowrap-control rounded border border-[#EF4444]/40 bg-[#EF4444]/15 px-2.5 py-1 text-[#FCA5A5]">
                      DLQ: {batchResult.dlqCount}
                    </span>
                  </div>

                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => downloadText("repaired.jsonl", batchResult.repairedJsonl)}
                      disabled={!batchResult.repairedJsonl}
                      className="nowrap-control inline-flex cursor-pointer items-center gap-1.5 rounded-md bg-[#22C55E] px-3 py-1.5 text-xs font-semibold text-[#052E16] hover:bg-[#4ADE80] disabled:opacity-40"
                    >
                      <IconDownload size={14} stroke={2} aria-hidden="true" />
                      <span>repaired.jsonl</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => downloadText("dlq.jsonl", batchResult.dlqJsonl)}
                      disabled={!batchResult.dlqJsonl}
                      className="nowrap-control inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-[#374A6D] bg-[#161F31] px-3 py-1.5 text-xs font-medium text-[#F8FAFC] hover:border-[#EF4444] disabled:opacity-40"
                    >
                      <IconDownload size={14} stroke={1.75} aria-hidden="true" />
                      <span>dlq.jsonl</span>
                    </button>
                  </div>
                </div>

                <div className="max-h-96 overflow-auto rounded-md border border-[#25324A]">
                  <table className="w-full text-left font-mono text-xs">
                    <thead className="bg-[#0B1220] text-[#94A3B8]">
                      <tr>
                        <th className="px-3 py-2 font-medium">Custom ID</th>
                        <th className="px-3 py-2 font-medium">Status</th>
                        <th className="px-3 py-2 font-medium">AST Operations / Errors</th>
                        <th className="px-3 py-2 text-right font-medium">Time</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#1E293B]">
                      {batchResult.rows.map((row, idx) => (
                        <tr key={`${row.customId}-${idx}`} className="bg-[#111827]">
                          <td className="px-3 py-2 text-[#F8FAFC]">{row.customId}</td>
                          <td className="px-3 py-2">
                            <span
                              className={`nowrap-control rounded-full border px-2 py-0.5 text-[11px] ${
                                row.status === "DLQ"
                                  ? "border-[#EF4444]/40 bg-[#EF4444]/15 text-[#FCA5A5]"
                                  : row.status === "REPAIRED"
                                  ? "border-[#22C55E]/40 bg-[#22C55E]/15 text-[#4ADE80]"
                                  : "border-[#38BDF8]/40 bg-[#38BDF8]/15 text-[#38BDF8]"
                              }`}
                            >
                              {row.status}
                            </span>
                          </td>
                          <td className="px-3 py-2 text-[#CBD5E1]">
                            {row.status === "DLQ"
                              ? row.errorSummary
                              : row.operations.length > 0
                              ? row.operations.join(", ")
                              : "Clean JSON"}
                          </td>
                          <td className="px-3 py-2 text-right tabular-nums text-[#94A3B8]">
                            {row.durationMs.toFixed(2)}ms
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
