"use client";

import React, { useMemo, useState } from "react";
import {
  repairAndValidate,
  type JsonSchemaNode,
  type RepairAndValidateResult,
} from "@batchpilot/repair";
import {
  IconAlertCircle,
  IconCheck,
  IconCode,
  IconServer,
} from "@tabler/icons-react";
import { REPAIR_PRESETS, SCHEMA_PRESETS } from "@/lib/presets";

export function RepairLabView() {
  const [selectedPresetId, setSelectedPresetId] = useState<string>(REPAIR_PRESETS[0].id);
  const [rawText, setRawText] = useState<string>(REPAIR_PRESETS[0].rawText);
  const [schemaId, setSchemaId] = useState<string>(REPAIR_PRESETS[0].schemaId);
  const [schemaText, setSchemaText] = useState<string>(
    JSON.stringify(SCHEMA_PRESETS[REPAIR_PRESETS[0].schemaId].schema, null, 2)
  );
  const [serverResult, setServerResult] = useState<RepairAndValidateResult | null>(null);
  const [serverLoading, setServerLoading] = useState(false);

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

  return (
    <div className="space-y-6">
      {/* Preset Bar */}
      <section className="rounded-lg border border-[#25324A] bg-[#111827] p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-semibold text-[#F8FAFC]">
            Partial-JSON AST Repair & Zod Gatekeeper
          </h2>
          <button
            type="button"
            onClick={runServerAudit}
            disabled={!schemaParsed.ok || serverLoading}
            className="nowrap-control inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-[#374A6D] bg-[#161F31] px-3 py-1.5 text-xs font-medium text-[#F8FAFC] transition hover:border-[#22C55E] disabled:opacity-50"
          >
            <IconServer size={14} stroke={1.75} aria-hidden="true" />
            <span>{serverLoading ? "Auditing..." : "Verify via /api/repair"}</span>
          </button>
        </div>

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
      </section>

      {/* Split Editor & Output */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left: Raw Broken LLM Output + JSON Schema */}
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

        {/* Right: Repaired JSON, Byte Operations, Coercion Audit */}
        <div className="space-y-5 lg:col-span-6">
          <section className="rounded-lg border border-[#25324A] bg-[#111827] p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <IconCode size={16} stroke={1.75} className="text-[#94A3B8]" aria-hidden="true" />
                <h3 className="text-sm font-semibold text-[#F8FAFC]">Repaired & Validated Output</h3>
              </div>

              {result && (
                <div className="flex flex-wrap items-center gap-2">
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
              <pre className="max-h-72 overflow-auto rounded-md border border-[#25324A] bg-[#0B1220] p-3 font-mono text-xs leading-relaxed text-[#4ADE80]">
                {result.repairedText || "(no JSON root token found)"}
              </pre>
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

          {/* Byte-Level Operations & Coercion Audit */}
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
    </div>
  );
}
