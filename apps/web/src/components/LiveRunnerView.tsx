"use client";

import React, { useState } from "react";
import type { BatchProviderName } from "@batchpilot/core";
import { PROVIDER_CATALOG } from "@batchpilot/providers";
import { IconKey, IconPlayerPlay, IconRefresh } from "@tabler/icons-react";
import { DATASET_PRESETS } from "@/lib/presets";

interface LiveRowResult {
  customId: string;
  canonicalId: string;
  dedupHit: boolean;
  ok: boolean;
  repaired: boolean;
  data?: unknown;
  error?: string;
  operations: string[];
}

export function LiveRunnerView() {
  const preset = DATASET_PRESETS[0];
  const [provider, setProvider] = useState<BatchProviderName>("openai");
  const [model, setModel] = useState<string>("gpt-4o-mini");
  const [apiKey, setApiKey] = useState<string>("");
  const [actionMode, setActionMode] = useState<"sync_fast_lane" | "submit_batch">("sync_fast_lane");
  const [datasetText, setDatasetText] = useState<string>(
    preset.datasetText.split("\n").slice(0, 5).join("\n")
  );
  const [systemPrompt, setSystemPrompt] = useState<string>(preset.systemPrompt);
  const [template, setTemplate] = useState<string>(preset.userPromptTemplate);
  const [schemaText, setSchemaText] = useState<string>(JSON.stringify(preset.jsonSchema, null, 2));

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rows, setRows] = useState<LiveRowResult[] | null>(null);
  const [batchId, setBatchId] = useState<string | null>(null);
  const [pollStatus, setPollStatus] = useState<Record<string, unknown> | null>(null);

  const handleProviderChange = (next: BatchProviderName) => {
    setProvider(next);
    setModel(PROVIDER_CATALOG[next].models[0].id);
  };

  const executeLive = async () => {
    setLoading(true);
    setError(null);
    setRows(null);
    setPollStatus(null);
    try {
      const jsonSchema = JSON.parse(schemaText) as Record<string, unknown>;
      const res = await fetch("/api/run-live", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: actionMode,
          provider,
          model,
          apiKey,
          datasetText,
          systemPrompt,
          userPromptTemplate: template,
          jsonSchema,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Live execution failed");

      if (actionMode === "sync_fast_lane") {
        setRows(json.rows as LiveRowResult[]);
      } else {
        setBatchId(json.submission?.batchId ?? null);
        setPollStatus(json);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Live runner error");
    } finally {
      setLoading(false);
    }
  };

  const handlePollBatch = async () => {
    if (!batchId) return;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/run-live", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "poll_batch",
          provider,
          apiKey,
          batchId,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Batch poll failed");
      setPollStatus(json);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Batch poll error");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
      <section className="space-y-4 rounded-lg border border-[#25324A] bg-[#111827] p-5 lg:col-span-5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-[#F8FAFC]">
            BYOK Live Micro-Batch Runner
          </h2>
          <span className="nowrap-control rounded border border-[#25324A] bg-[#0B1220] px-2 py-0.5 font-mono text-[11px] text-[#94A3B8]">
            Max 15 rows
          </span>
        </div>

        <p className="text-xs leading-relaxed text-[#94A3B8]">
          Keys stay in memory for the current request only and are never logged or stored. Duplicate
          rows are deduplicated via SHA-256 before any API call is sent.
        </p>

        <div>
          <label htmlFor="live-apikey" className="mb-1 block text-xs font-medium text-[#CBD5E1]">
            Provider API Key
          </label>
          <div className="relative flex items-center">
            <IconKey
              size={15}
              stroke={1.75}
              className="pointer-events-none absolute left-3 text-[#94A3B8]"
              aria-hidden="true"
            />
            <input
              id="live-apikey"
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={
                provider === "openai"
                  ? "sk-..."
                  : provider === "anthropic"
                  ? "sk-ant-..."
                  : "AIza..."
              }
              autoComplete="off"
              className="h-10 w-full rounded-md border border-[#2C3B59] bg-[#0B1220] pl-9 pr-3 font-mono text-xs text-[#F8FAFC] placeholder:text-[#94A3B8] focus:border-[#22C55E] focus:outline-none"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="live-provider" className="mb-1 block text-xs font-medium text-[#CBD5E1]">
              Provider
            </label>
            <select
              id="live-provider"
              value={provider}
              onChange={(e) => handleProviderChange(e.target.value as BatchProviderName)}
              className="h-10 w-full rounded-md border border-[#2C3B59] bg-[#0B1220] px-2.5 text-xs text-[#F8FAFC] focus:border-[#22C55E] focus:outline-none"
            >
              <option value="openai">OpenAI</option>
              <option value="anthropic">Anthropic</option>
              <option value="gemini">Gemini</option>
            </select>
          </div>
          <div>
            <label htmlFor="live-model" className="mb-1 block text-xs font-medium text-[#CBD5E1]">
              Model
            </label>
            <select
              id="live-model"
              value={model}
              onChange={(e) => setModel(e.target.value)}
              className="h-10 w-full rounded-md border border-[#2C3B59] bg-[#0B1220] px-2.5 text-xs text-[#F8FAFC] focus:border-[#22C55E] focus:outline-none"
            >
              {PROVIDER_CATALOG[provider].models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => setActionMode("sync_fast_lane")}
            className={`nowrap-control cursor-pointer rounded-md border px-3 py-2 text-xs font-medium ${
              actionMode === "sync_fast_lane"
                ? "border-[#22C55E] bg-[#22C55E]/15 text-[#4ADE80]"
                : "border-[#25324A] bg-[#0B1220] text-[#CBD5E1]"
            }`}
          >
            Fast-Lane Sync + Repair
          </button>
          <button
            type="button"
            onClick={() => setActionMode("submit_batch")}
            className={`nowrap-control cursor-pointer rounded-md border px-3 py-2 text-xs font-medium ${
              actionMode === "submit_batch"
                ? "border-[#22C55E] bg-[#22C55E]/15 text-[#4ADE80]"
                : "border-[#25324A] bg-[#0B1220] text-[#CBD5E1]"
            }`}
          >
            Submit 50%-Off Batch
          </button>
        </div>

        <div>
          <label htmlFor="live-system" className="mb-1 block text-xs font-medium text-[#CBD5E1]">
            System Prompt
          </label>
          <input
            id="live-system"
            type="text"
            value={systemPrompt}
            onChange={(e) => setSystemPrompt(e.target.value)}
            className="h-9 w-full rounded-md border border-[#2C3B59] bg-[#0B1220] px-3 text-xs text-[#F8FAFC]"
          />
        </div>

        <div>
          <label htmlFor="live-template" className="mb-1 block text-xs font-medium text-[#CBD5E1]">
            User Template
          </label>
          <input
            id="live-template"
            type="text"
            value={template}
            onChange={(e) => setTemplate(e.target.value)}
            className="h-9 w-full rounded-md border border-[#2C3B59] bg-[#0B1220] px-3 font-mono text-xs text-[#F8FAFC]"
          />
        </div>

        <div>
          <label htmlFor="live-dataset" className="mb-1 block text-xs font-medium text-[#CBD5E1]">
            Micro-Batch Dataset (CSV or NDJSON)
          </label>
          <textarea
            id="live-dataset"
            rows={5}
            value={datasetText}
            onChange={(e) => setDatasetText(e.target.value)}
            spellCheck={false}
            className="w-full rounded-md border border-[#2C3B59] bg-[#0B1220] p-2.5 font-mono text-xs text-[#CBD5E1]"
          />
        </div>

        <div>
          <label htmlFor="live-schema" className="mb-1 block text-xs font-medium text-[#CBD5E1]">
            Target JSON Schema
          </label>
          <textarea
            id="live-schema"
            rows={4}
            value={schemaText}
            onChange={(e) => setSchemaText(e.target.value)}
            spellCheck={false}
            className="w-full rounded-md border border-[#2C3B59] bg-[#0B1220] p-2.5 font-mono text-xs text-[#94A3B8]"
          />
        </div>

        <button
          type="button"
          onClick={executeLive}
          disabled={loading || apiKey.trim().length < 8}
          className="nowrap-control inline-flex w-full cursor-pointer items-center justify-center gap-2 rounded-md bg-[#22C55E] px-4 py-2.5 text-xs font-semibold text-[#052E16] hover:bg-[#4ADE80] disabled:opacity-45"
        >
          <IconPlayerPlay size={14} stroke={2} aria-hidden="true" />
          <span>{loading ? "Running Live Request..." : "Execute Live Run"}</span>
        </button>

        {error && (
          <div
            role="alert"
            className="rounded-md border border-[#EF4444]/40 bg-[#EF4444]/10 p-3 text-xs text-[#FCA5A5]"
          >
            {error}
          </div>
        )}
      </section>

      <section className="space-y-4 rounded-lg border border-[#25324A] bg-[#111827] p-5 lg:col-span-7">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-[#F8FAFC]">Live Execution Results</h3>
          {batchId && (
            <button
              type="button"
              onClick={handlePollBatch}
              disabled={loading}
              className="nowrap-control inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-[#374A6D] bg-[#161F31] px-3 py-1.5 text-xs font-medium text-[#F8FAFC] hover:border-[#22C55E]"
            >
              <IconRefresh size={14} stroke={1.75} aria-hidden="true" />
              <span>Poll Batch Status</span>
            </button>
          )}
        </div>

        {!rows && !pollStatus && (
          <div className="rounded-md border border-[#25324A] bg-[#0B1220] p-6 text-xs text-[#94A3B8]">
            Enter an OpenAI, Anthropic, or Gemini API key on the left and run either the AIMD
            Fast-Lane Sync path or submit a live 50%-off Batch shard.
          </div>
        )}

        {rows && (
          <div className="overflow-x-auto rounded-md border border-[#25324A]">
            <table className="w-full text-left font-mono text-xs">
              <thead className="bg-[#0B1220] text-[#94A3B8]">
                <tr>
                  <th className="px-3 py-2 font-medium">Custom ID</th>
                  <th className="px-3 py-2 font-medium">Source</th>
                  <th className="px-3 py-2 font-medium">Status</th>
                  <th className="px-3 py-2 font-medium">Validated JSON / Error</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1E293B]">
                {rows.map((r) => (
                  <tr key={r.customId} className="bg-[#111827]">
                    <td className="px-3 py-2 text-[#F8FAFC]">{r.customId}</td>
                    <td className="px-3 py-2 text-[#38BDF8]">
                      {r.dedupHit ? `Cache (${r.canonicalId})` : "Live API"}
                    </td>
                    <td className="px-3 py-2">
                      <span
                        className={`nowrap-control rounded-full border px-2 py-0.5 text-[11px] ${
                          r.ok
                            ? "border-[#22C55E]/40 bg-[#22C55E]/15 text-[#4ADE80]"
                            : "border-[#EF4444]/40 bg-[#EF4444]/15 text-[#FCA5A5]"
                        }`}
                      >
                        {r.ok ? (r.repaired ? "REPAIRED" : "VALID") : "FAILED"}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-[#CBD5E1]">
                      {r.ok ? JSON.stringify(r.data) : r.error}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {pollStatus && (
          <pre className="max-h-96 overflow-auto rounded-md border border-[#25324A] bg-[#0B1220] p-3 font-mono text-xs text-[#38BDF8]">
            {JSON.stringify(pollStatus, null, 2)}
          </pre>
        )}
      </section>
    </div>
  );
}
